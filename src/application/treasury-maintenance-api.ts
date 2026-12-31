import { timingSafeEqual } from "node:crypto";
import type { SqlPool } from "./quote-issuer.js";
import { releaseExpiredQuoteReservations } from "./quote-expiry-worker.js";
import { readTreasuryReconciliation } from "./treasury-audit.js";
import { reconcileSubmittedExecutions } from "./execution-reconciliation-worker.js";
import { releaseExpiredParticipantCycleQuotes } from "./participant-cycle-api.js";
import type { RpcTransport } from "./pons-v4-readonly-provider.js";
import { ABC_PONS_V4_MARKET } from "./abc-pons-v4-market.js";

async function readOnchainTreasuryUsdGBalance(rpc: RpcTransport): Promise<bigint> {
  const chainId = BigInt(String(await rpc("eth_chainId", [])));
  if (chainId !== BigInt(ABC_PONS_V4_MARKET.chainId)) {
    throw new Error("Treasury balance RPC is connected to the wrong EVM chain");
  }
  const data = "0x70a08231" +
    ABC_PONS_V4_MARKET.executionTreasuryWallet.slice(2).toLowerCase().padStart(64, "0");
  const raw = await rpc("eth_call", [{
    to: ABC_PONS_V4_MARKET.quoteAssetAddress,
    data,
  }, "latest"]);
  if (typeof raw !== "string" || !/^0x[0-9a-f]{64}$/i.test(raw)) {
    throw new Error("Central treasury USDG balance read returned invalid ABI data");
  }
  return BigInt(raw);
}

function authorized(request: Request, secret: string | null): boolean {
  if (!secret) return false;
  const supplied = request.headers.get("authorization") ?? "";
  const expected = "Bearer " + secret;
  const a = Buffer.from(supplied);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Scheduled, secret-protected maintenance. It only releases safely expired quotes and reads accounting. */
export function createTreasuryMaintenanceHandler(pool: SqlPool, secret: string | null, rpc: RpcTransport | null) {
  return async (request: Request): Promise<Response> => {
    if (request.method !== "GET" && request.method !== "POST") {
      return new Response(JSON.stringify({ error: "METHOD_NOT_ALLOWED" }), {
        status: 405, headers: { "content-type": "application/json", allow: "GET, POST", "cache-control": "no-store" },
      });
    }
    if (!authorized(request, secret)) {
      return new Response(JSON.stringify({ error: "UNAUTHORIZED" }), {
        status: 401, headers: { "content-type": "application/json", "cache-control": "no-store" },
      });
    }
    try {
      const expiry = await releaseExpiredQuoteReservations(pool, 100);
      const cycleExpiry = await releaseExpiredParticipantCycleQuotes(pool, 100);
      if (!rpc) throw new Error("Read-only Robinhood RPC is not configured");
      const receiptReconciliation = await reconcileSubmittedExecutions(pool, rpc, 50);
      const onchainTreasuryUsdGBalance = await readOnchainTreasuryUsdGBalance(rpc);
      const reconciliation = await readTreasuryReconciliation(pool, onchainTreasuryUsdGBalance);
      const body = JSON.stringify({
        status: reconciliation.reconciled ? "RECONCILED" : "RECONCILIATION_MISMATCH",
        expiry,
        cycleExpiry,
        receiptReconciliation,
        reconciliation,
      }, (_key, value) => typeof value === "bigint" ? value.toString() : value);
      return new Response(body, {
        status: reconciliation.reconciled ? 200 : 409,
        headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
      });
    } catch (error) {
      console.error("[treasury-maintenance] failed", error instanceof Error ? error.message : "unknown error");
      return new Response(JSON.stringify({ error: "TREASURY_MAINTENANCE_FAILED" }), {
        status: 503, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
      });
    }
  };
}
