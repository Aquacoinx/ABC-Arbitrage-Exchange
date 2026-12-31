import { Pool } from "pg";
import { decodeFunctionData, keccak256, toHex } from "viem";
import { createHash } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { SUPABASE_ROOT_CA_PEM } from "../../src/application/supabase-root-ca.js";
import { createSupabaseParticipantIdentityVerifier } from "../../src/application/participant-registration-api.js";
import { createPostgresExecutionJournal } from "../../src/application/postgres-execution-journal.js";
import { ABC_PONS_V4_MARKET } from "../../src/application/abc-pons-v4-market.js";
import { ABC_RECIPIENT_TREASURY_VAULT_ABI } from "../../src/application/treasury-vault-call.js";

let pool: Pool | undefined;
function getPool(): Pool {
  if (pool) return pool;
  const url = process.env.DATABASE_URL || process.env.POSTGRES_URL || process.env.POSTGRES_URL_NON_POOLING;
  if (!url) throw new Error("ABC database connection is not configured");
  const parsed = new URL(url);
  for (const key of ["sslmode", "sslrootcert", "sslcert", "sslkey", "sslpassword"]) parsed.searchParams.delete(key);
  pool = new Pool({ connectionString: parsed.toString(), ssl: { ca: SUPABASE_ROOT_CA_PEM, rejectUnauthorized: true }, max: 3, idleTimeoutMillis: 10_000, connectionTimeoutMillis: 5_000 });
  return pool;
}
function send(response: ServerResponse, status: number, body: Record<string, unknown>) {
  response.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "private, no-store", vary: "authorization" });
  response.end(JSON.stringify(body));
}
export default async function handler(request: IncomingMessage, response: ServerResponse) {
  if (request.method !== "POST") return send(response, 405, { error: "METHOD_NOT_ALLOWED" });
  const match = /^Bearer ([^\s]+)$/i.exec(request.headers.authorization ?? "");
  if (!match) return send(response, 401, { error: "AUTHENTICATION_REQUIRED" });
  const supabaseUrl = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey = process.env.SUPABASE_ANON_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!supabaseUrl || !anonKey) return send(response, 503, { error: "AUTH_CONFIGURATION_UNAVAILABLE" });
  const identity = await createSupabaseParticipantIdentityVerifier(supabaseUrl, anonKey)(match[1]!);
  if (!identity || identity.walletAddress.toLowerCase() !== ABC_PONS_V4_MARKET.centralWallet.toLowerCase()) {
    return send(response, 403, { error: "ABC_TREASURY_WALLET_REQUIRED" });
  }
  const chunks: Buffer[] = []; let size = 0;
  try {
    for await (const part of request) {
      const chunk = Buffer.isBuffer(part) ? part : Buffer.from(part); size += chunk.length;
      if (size > 4096) return send(response, 413, { error: "REQUEST_TOO_LARGE" });
      chunks.push(chunk);
    }
    const body: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (!body || typeof body !== "object" || Array.isArray(body)) return send(response, 400, { error: "INVALID_REQUEST" });
    const value = body as Record<string, unknown>;
    const key = typeof value.idempotencyKey === "string" ? value.idempotencyKey : "";
    const journal = createPostgresExecutionJournal(getPool());
    if (value.action === "status") {
      const quoteIssuanceEnabled = process.env.ABC_QUOTE_POLICY_ENABLED === "true";
      const executionEnabled = process.env.ABC_EXECUTION_ENABLED === "true";
      const signingEnabled = process.env.ABC_SIGNING_ENABLED === "true";
      const broadcastingEnabled = process.env.ABC_BROADCASTING_ENABLED === "true";
      const emergencyPaused = process.env.ABC_EMERGENCY_PAUSED === "true";
      return send(response, 200, {
        quoteIssuanceEnabled,
        executionEnabled,
        signingEnabled,
        broadcastingEnabled,
        emergencyPaused,
        payoutReady: quoteIssuanceEnabled && executionEnabled && signingEnabled &&
          broadcastingEnabled && !emergencyPaused,
      });
    }
    if (value.action === "reserve") {
      // Server-side kill switch: browser policy checks are never an authorization boundary.
      const executionEnabled = process.env.ABC_EXECUTION_ENABLED === "true";
      const signingEnabled = process.env.ABC_SIGNING_ENABLED === "true";
      const broadcastingEnabled = process.env.ABC_BROADCASTING_ENABLED === "true";
      const quoteEnabled = process.env.ABC_QUOTE_POLICY_ENABLED === "true";
      const emergencyPaused = process.env.ABC_EMERGENCY_PAUSED === "true";
      if (!executionEnabled || !signingEnabled || !broadcastingEnabled || !quoteEnabled || emergencyPaused) {
        return send(response, 423, { error: "ABC_EXECUTION_DISABLED" });
      }
      const hash = typeof value.requestHash === "string" ? value.requestHash : "";
      const request = value.request && typeof value.request === "object" && !Array.isArray(value.request)
        ? value.request as Record<string, unknown> : null;
      const payoutKey = /^abc-payout:([0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})(?::[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})?$/i.exec(key);
      if (!request || !payoutKey || request.idempotencyKey !== key || request.chainId !== 4663 ||
          typeof request.to !== "string" || !/^0x[0-9a-f]{40}$/i.test(request.to) ||
          typeof request.data !== "string" || !/^0x(?:[0-9a-f]{2})+$/i.test(request.data) ||
          !["valueWei","gasLimit","maxFeePerGasWei","maxPriorityFeePerGasWei","nonce","amountUsdGAtomic"].every((field) =>
            typeof request[field] === "string" && /^(0|[1-9][0-9]*)$/.test(request[field] as string)) ||
          typeof request.expiresAtMs !== "number" || !Number.isSafeInteger(request.expiresAtMs)) {
        return send(response, 400, { error: "INVALID_EXECUTION_REQUEST" });
      }
      const amount = BigInt(request.amountUsdGAtomic as string);
      const valueWei = BigInt(request.valueWei as string);
      const gasLimit = BigInt(request.gasLimit as string);
      const maxFee = BigInt(request.maxFeePerGasWei as string);
      const maxPriorityFee = BigInt(request.maxPriorityFeePerGasWei as string);
      if (valueWei !== 0n || gasLimit < 21_000n || gasLimit > 250_000n ||
          maxFee <= 0n || maxFee > 100_000_000_000n ||
          maxPriorityFee < 0n || maxPriorityFee > maxFee || maxPriorityFee > 10_000_000_000n ||
          BigInt(request.nonce as string) < 0n || amount <= 0n || amount > 105_000_000n ||
          request.expiresAtMs <= Date.now() || request.expiresAtMs > Date.now() + 300_000) {
        return send(response, 400, { error: "EXECUTION_TERMS_OUTSIDE_TREASURY_POLICY" });
      }
      const settlement = await getPool().query(
        `SELECT lower(t.wallet_address) AS participant_wallet,
                q.buyback_amount_usdg_atomic::text AS payout_amount
           FROM abc_private.quotes q
           JOIN abc_private.traders t ON t.id = q.trader_id
           JOIN abc_private.settlement_intents si ON si.quote_id = q.id
           JOIN abc_private.quote_reservations qr ON qr.quote_id = q.id
          WHERE q.id = $1 AND q.status = 'ACCEPTED'
            AND si.status = 'AWAITING_TREASURY_PAYOUT'
            AND qr.status = 'ACTIVE'`,
        [payoutKey[1]],
      );
      let pending = settlement.rows[0] as { participant_wallet?: string; payout_amount?: string } | undefined;
      let cyclePayout = false;
      if (!pending) {
        const cycle = await getPool().query(
          `SELECT lower(wallet_address) AS participant_wallet,
                  total_payout_usdg_atomic::text AS payout_amount
             FROM abc_private.participant_cycles
            WHERE id=$1 AND status IN ('PAYOUT_QUEUED','CANCEL_PENDING')
              AND reserved_usdg_atomic IS NOT NULL`,
          [payoutKey[1]],
        );
        pending = cycle.rows[0] as { participant_wallet?: string; payout_amount?: string } | undefined;
        cyclePayout = Boolean(pending);
      }
      let recipient = "";
      if (cyclePayout) {
        const vaultAddress = process.env.ABC_PAYOUT_VAULT_ADDRESS || "";
        if (!/^0x[0-9a-f]{40}$/i.test(vaultAddress) || request.to.toLowerCase() !== vaultAddress.toLowerCase()) {
          return send(response, 423, { error: "ABC_RECIPIENT_TREASURY_VAULT_NOT_CONFIGURED" });
        }
        try {
          const decoded = decodeFunctionData({
            abi: ABC_RECIPIENT_TREASURY_VAULT_ABI,
            data: request.data as `0x${string}`,
          });
          if (decoded.functionName !== "executePayout") throw new Error("wrong method");
          const [vaultRecipient, vaultAmount, payoutId, vaultNonce, expiry, signature] = decoded.args;
          const expectedPayoutId = keccak256(toHex("ABC:participant-cycle-payout:" + payoutKey[1]));
          if (payoutId.toLowerCase() !== expectedPayoutId.toLowerCase() ||
              vaultNonce !== BigInt(expectedPayoutId) || vaultAmount !== amount ||
              expiry <= BigInt(Math.floor(Date.now() / 1000)) ||
              expiry > BigInt(Math.floor(Date.now() / 1000) + 300) ||
              signature.length !== 132) throw new Error("payout authorization mismatch");
          recipient = vaultRecipient.toLowerCase();
        } catch {
          return send(response, 400, { error: "INVALID_VAULT_PAYOUT_CALL" });
        }
      } else {
        if (request.to.toLowerCase() !== ABC_PONS_V4_MARKET.quoteAssetAddress.toLowerCase() ||
            !/^0xa9059cbb[0-9a-f]{128}$/i.test(request.data)) {
          return send(response, 400, { error: "INVALID_LEGACY_USDG_TRANSFER" });
        }
        const recipientWord = request.data.slice(10, 74);
        const amountWord = request.data.slice(74, 138);
        if (recipientWord.slice(0, 24) !== "0".repeat(24)) {
          return send(response, 400, { error: "INVALID_USDG_TRANSFER_RECIPIENT" });
        }
        recipient = ("0x" + recipientWord.slice(24)).toLowerCase();
        if (BigInt("0x" + amountWord) !== amount) {
          return send(response, 400, { error: "INVALID_USDG_TRANSFER_AMOUNT" });
        }
      }
      if (!pending || pending.participant_wallet !== recipient ||
          pending.payout_amount !== amount.toString()) {
        return send(response, 409, { error: "PAYOUT_DOES_NOT_MATCH_PENDING_SETTLEMENT" });
      }
      const canonical = [
        request.chainId, request.to.toLowerCase(), request.data.toLowerCase(),
        request.valueWei, request.gasLimit, request.maxFeePerGasWei, request.maxPriorityFeePerGasWei,
        request.nonce, request.amountUsdGAtomic, request.expiresAtMs,
      ].join(":");
      const expectedHash = createHash("sha256").update(canonical).digest("hex");
      if (!/^[0-9a-f]{64}$/.test(hash) || expectedHash !== hash) {
        return send(response, 400, { error: "EXECUTION_REQUEST_HASH_MISMATCH" });
      }
      if (cyclePayout) {
        const client = await getPool().connect();
        let open = false;
        try {
          await client.query("BEGIN ISOLATION LEVEL READ COMMITTED"); open = true;
          const lockedCycle = await client.query<{ wallet_address: string; total_payout_usdg_atomic: string }>(
            `SELECT lower(wallet_address) AS wallet_address,total_payout_usdg_atomic::text
               FROM abc_private.participant_cycles
              WHERE id=$1 AND status IN ('PAYOUT_QUEUED','CANCEL_PENDING')
                AND reserved_usdg_atomic IS NOT NULL
              FOR UPDATE`,
            [payoutKey[1]],
          );
          const current = lockedCycle.rows[0];
          if (!current || current.wallet_address !== recipient.toLowerCase() ||
              current.total_payout_usdg_atomic !== amount.toString()) {
            await client.query("ROLLBACK"); open = false;
            return send(response, 409, { error: "PAYOUT_DOES_NOT_MATCH_PENDING_CYCLE" });
          }
          const result = await journal.reserve(key, hash, {
            chainId: 4663, to: request.to, data: request.data,
            valueWei: BigInt(request.valueWei as string),
            gasLimit: BigInt(request.gasLimit as string),
            maxFeePerGasWei: BigInt(request.maxFeePerGasWei as string),
            maxPriorityFeePerGasWei: BigInt(request.maxPriorityFeePerGasWei as string),
            nonce: BigInt(request.nonce as string),
            amountUsdGAtomic: BigInt(request.amountUsdGAtomic as string),
            expiresAtMs: request.expiresAtMs, idempotencyKey: key,
          });
          await client.query("COMMIT"); open = false;
          return send(response, 200, { status: result });
        } catch (error) {
          if (open) { try { await client.query("ROLLBACK"); } catch { /* preserve original */ } }
          throw error;
        } finally { client.release(); }
      }
      const result = await journal.reserve(key, hash, {
        chainId: 4663, to: request.to, data: request.data,
        valueWei: BigInt(request.valueWei as string),
        gasLimit: BigInt(request.gasLimit as string),
        maxFeePerGasWei: BigInt(request.maxFeePerGasWei as string),
        maxPriorityFeePerGasWei: BigInt(request.maxPriorityFeePerGasWei as string),
        nonce: BigInt(request.nonce as string),
        amountUsdGAtomic: BigInt(request.amountUsdGAtomic as string),
        expiresAtMs: request.expiresAtMs, idempotencyKey: key,
      });
      return send(response, 200, { status: result });
    }
    if (value.action === "submitted") {
      const hash = typeof value.transactionHash === "string" ? value.transactionHash : "";
      await journal.markSubmitted(key, hash);
      return send(response, 200, { status: "SUBMITTED" });
    }
    if (value.action === "failed") {
      const reason = typeof value.reason === "string" ? value.reason.slice(0, 2000) : "Wallet submission failed";
      await journal.markFailed(key, reason);
      return send(response, 200, { status: "FAILED" });
    }
    return send(response, 400, { error: "UNSUPPORTED_ACTION" });
  } catch (error) {
    const failure = error as { code?: unknown; name?: unknown };
    console.error("[abc-treasury-execution-journal] request-failed", { code: typeof failure?.code === "string" ? failure.code : "UNCLASSIFIED", name: typeof failure?.name === "string" ? failure.name : "Error" });
    return send(response, 503, { error: "EXECUTION_JOURNAL_UNAVAILABLE" });
  }
}