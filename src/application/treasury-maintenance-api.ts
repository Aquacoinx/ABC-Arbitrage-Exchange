import { timingSafeEqual } from "node:crypto";
import type { SqlPool } from "./quote-issuer.js";
import { releaseExpiredQuoteReservations } from "./quote-expiry-worker.js";
import { readTreasuryReconciliation } from "./treasury-audit.js";
import { reconcileSubmittedExecutions } from "./execution-reconciliation-worker.js";
import { releaseExpiredParticipantCycleQuotes } from "./participant-cycle-api.js";
import type { RpcTransport } from "./pons-v4-readonly-provider.js";
import { ABC_PONS_V4_MARKET } from "./abc-pons-v4-market.js";
import { requestDueAbcDeposits } from "./abc-inventory-lifecycle.js";
import { processDueAbcReturnQuotes } from "./abc-return-quote-worker.js";
import { createPonsV4ReadOnlyProvider } from "./pons-v4-readonly-provider.js";
import { scanManualAbcReturnWalletFunding } from "./manual-abc-return-funding-worker.js";
import { retryUnaccruedAbcReturnReferralRewards } from "./abc-return-referral-accounting.js";


export function isAuthorizedMaintenanceRequest(request: Request, secret: string | null): boolean {
  if (!secret) return false;
  const supplied = request.headers.get("authorization") ?? "";
  const expected = "Bearer " + secret;
  const a = Buffer.from(supplied);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function participantCycleAutomationEnabled(environment: NodeJS.ProcessEnv = process.env): boolean {
  return environment.ABC_PARTICIPANT_RETURN_ENABLED === "true" &&
    environment.ABC_EMERGENCY_PAUSED === "false";
}

export function payoutWorkerFailed(result: Record<string, unknown>): boolean {
  if (result.status === "FAILED" || result.status === "CONFIGURATION_INCOMPLETE") return true;
  const hasPositiveCount = (value: unknown, field: string): boolean =>
    typeof value === "object" && value !== null && field in value &&
    Number((value as Record<string, unknown>)[field]) > 0;
  return hasPositiveCount(result.execution, "failed") ||
    hasPositiveCount(result.reconciliation, "rejected") ||
    hasPositiveCount(result.receiptReconciliation, "rejected");
}

export async function recordTreasuryMaintenanceHealth(
  pool: SqlPool,
  status: "RUNNING" | "SUCCEEDED" | "FAILED",
  result: Record<string, unknown> = {},
  error: string | null = null,
): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query(
      `INSERT INTO abc_private.worker_health
         (worker_name,status,started_at,completed_at,last_error,result,updated_at)
       VALUES ('treasury-maintenance',$1,clock_timestamp(),
               CASE WHEN $1='RUNNING' THEN NULL ELSE clock_timestamp() END,
               $2,$3::jsonb,clock_timestamp())
       ON CONFLICT(worker_name) DO UPDATE SET
         status=EXCLUDED.status,
         started_at=CASE WHEN EXCLUDED.status='RUNNING' THEN clock_timestamp()
                         ELSE abc_private.worker_health.started_at END,
         completed_at=EXCLUDED.completed_at,
         last_error=EXCLUDED.last_error,
         result=EXCLUDED.result,
         updated_at=clock_timestamp()`,
      [status, error, JSON.stringify(result)],
    );
  } finally { client.release(); }
}

/** Scheduled, secret-protected maintenance. Payout health is part of the worker result. */
export function createTreasuryMaintenanceHandler(
  pool: SqlPool, secret: string | null, rpc: RpcTransport | null,
  automatedPayouts?: () => Promise<Record<string, unknown>>,
) {
  return async (request: Request): Promise<Response> => {
    if (request.method !== "GET" && request.method !== "POST") {
      return new Response(JSON.stringify({ error: "METHOD_NOT_ALLOWED" }), {
        status: 405, headers: { "content-type": "application/json", allow: "GET, POST", "cache-control": "no-store" },
      });
    }
    if (!isAuthorizedMaintenanceRequest(request, secret)) {
      return new Response(JSON.stringify({ error: "UNAUTHORIZED" }), {
        status: 401, headers: { "content-type": "application/json", "cache-control": "no-store" },
      });
    }
    try {
      await recordTreasuryMaintenanceHealth(pool, "RUNNING");
      const expiry = await releaseExpiredQuoteReservations(pool, 100);
      const cycleExpiry = await releaseExpiredParticipantCycleQuotes(pool, 100);
      // Manual ABC top-ups are independently verified and credited even while
      // participant quote/transfer execution remains paused.
      let manualAbcFunding: Record<string, unknown>;
      if (!rpc) {
        manualAbcFunding = { scannedBlocks: 0, credited: 0, ignored: 0, status: "READ_ONLY_RPC_NOT_CONFIGURED" };
      } else {
        try {
          manualAbcFunding = await scanManualAbcReturnWalletFunding({ pool, rpc, confirmations: 64, maxBlockRange: 5_000_000 });
        } catch (error) {
          // A funding scan outage must be visible but must not prevent unrelated
          // fee-ledger reconciliation and receipt recovery from running.
          manualAbcFunding = { scannedBlocks: 0, credited: 0, ignored: 0, status: "SCAN_UNAVAILABLE",
            reason: error instanceof Error ? error.message.slice(0,120) : "UNKNOWN" };
        }
      }
      const returnQuotesEnabled = participantCycleAutomationEnabled();
      // Do not request participant deposits while the return programme is paused.
      const abcDepositRequests = returnQuotesEnabled ? await requestDueAbcDeposits(pool, 100) : [];
      const abcReturnQuotes = returnQuotesEnabled && rpc ? await processDueAbcReturnQuotes({
        pool, provider: createPonsV4ReadOnlyProvider(rpc),
        configuration: {
          chainId: ABC_PONS_V4_MARKET.chainId, protocolVersion: "UNISWAP_V4_PONS_HOOK",
          poolType: "UNISWAP_V4_SINGLETON", tokenAddress: ABC_PONS_V4_MARKET.tokenAddress,
          poolAddress: ABC_PONS_V4_MARKET.poolManagerAddress, poolId: ABC_PONS_V4_MARKET.poolId,
          hookAddress: ABC_PONS_V4_MARKET.hookAddress, quoteAssetAddress: ABC_PONS_V4_MARKET.quoteAssetAddress,
          tokenDecimals: ABC_PONS_V4_MARKET.expectedTokenDecimals, quoteAssetDecimals: ABC_PONS_V4_MARKET.expectedQuoteDecimals,
        }, limit: 10,
      }) : { scanned: 0, queued: 0, skipped: 0, failed: 0, status: returnQuotesEnabled ? "READ_ONLY_RPC_NOT_CONFIGURED" : "DISABLED" };
      const receiptReconciliation = rpc
        ? await reconcileSubmittedExecutions(pool, rpc, 50)
        : { status: "CONFIGURATION_INCOMPLETE", reason: "READ_ONLY_RPC_NOT_CONFIGURED" };
      const abcReturnReferralReconciliation = await retryUnaccruedAbcReturnReferralRewards(pool, 100);
      const automatedPayoutReconciliation = automatedPayouts
        ? await automatedPayouts()
        : { status: "CONFIGURATION_INCOMPLETE", reason: "PAYOUT_WORKER_NOT_CONFIGURED" };
      const reconciliation = await readTreasuryReconciliation(pool);
      const payoutFailed = payoutWorkerFailed(automatedPayoutReconciliation) ||
        Number((abcReturnQuotes as {failed?:number}).failed ?? 0) > 0 ||
        abcReturnReferralReconciliation.failed > 0;
      const healthy = reconciliation.reconciled && !payoutFailed;
      const body = JSON.stringify({
        status: !healthy
          ? payoutFailed ? "PAYOUT_WORKER_FAILED" : "RECONCILIATION_MISMATCH"
          : "RECONCILED",
        expiry,
        cycleExpiry,
        abcDepositRequests,
        manualAbcFunding,
        abcReturnQuotes,
        abcReturnReferralReconciliation,
        receiptReconciliation,
        automatedPayoutReconciliation,
        reconciliation,
      }, (_key, value) => typeof value === "bigint" ? value.toString() : value);
      const responseStatus = payoutFailed ? 503 : reconciliation.reconciled ? 200 : 409;
      await recordTreasuryMaintenanceHealth(
        pool,
        responseStatus === 200 ? "SUCCEEDED" : "FAILED",
        {
          treasuryStatus: reconciliation.reconciled ? "RECONCILED" : "MISMATCH",
          returnQuotes: {
            scanned: Number((abcReturnQuotes as {scanned?:number}).scanned ?? 0),
            queued: Number((abcReturnQuotes as {queued?:number}).queued ?? 0),
            failed: Number((abcReturnQuotes as {failed?:number}).failed ?? 0),
          },
          returnWalletSigner: (automatedPayoutReconciliation as {signerConfiguration?:{abcReturnWalletSigner?:string}}).signerConfiguration?.abcReturnWalletSigner ?? "UNREPORTED",
          payoutStatus: String((automatedPayoutReconciliation as {status?:unknown}).status ?? "UNKNOWN"),
          referralRetriesFailed: abcReturnReferralReconciliation.failed,
          receiptReconciliationStatus: String((receiptReconciliation as {status?:unknown}).status ?? "UNKNOWN"),
        },
      );
      return new Response(body, {
        status: responseStatus,
        headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
      });
    } catch (error) {
      const reason = error instanceof Error ? error.message.slice(0,160) : "UNKNOWN";
      try { await recordTreasuryMaintenanceHealth(pool, "FAILED", {}, reason); } catch { /* preserve original failure */ }
      console.error("[treasury-maintenance] failed", reason);
      return new Response(JSON.stringify({ error: "TREASURY_MAINTENANCE_FAILED" }), {
        status: 503, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
      });
    }
  };
}
