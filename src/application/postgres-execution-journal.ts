import { decodeFunctionData, keccak256, toHex, type Hex } from "viem";
import { ABC_RECIPIENT_TREASURY_VAULT_ABI } from "./treasury-vault-call.js";
import type { SqlPool } from "./quote-issuer.js";
import type { ExecutionJournal } from "./execution-controller.js";

/**
 * PostgreSQL-backed idempotency journal. A key that is already reserved or
 * failed is deliberately not re-used automatically: after an ambiguous RPC
 * outcome it must be reconciled before a new attempt is authorized.
 */
export function createPostgresExecutionJournal(pool: SqlPool): ExecutionJournal {
  return {
    async reserve(key, requestHash, request) {
      if (!/^[A-Za-z0-9:_-]{16,128}$/.test(key) || !/^[0-9a-f]{64}$/.test(requestHash)) {
        throw new Error("Invalid execution journal key or request hash");
      }
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const payoutKey = /^abc-payout:([0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})(?::[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})?$/i.exec(key);
        if (payoutKey) {
          const quoteKey = "abc-payout:" + payoutKey[1]!.toLowerCase();
          // Serialize all payout attempts for one quote. Only an explicitly
          // rejected (FAILED) attempt may be replaced; RESERVED or SUBMITTED
          // attempts block another transfer for the same participant quote.
          await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [quoteKey]);
          // Lock the cycle itself so cancellation and payout reservation cannot race.
          const cycle = await client.query<{
            wallet_address: string; status: string; total_payout_usdg_atomic: string;
            reserved_usdg_atomic: string | null; return_tx_hash: string | null;
            return_block_number: string | null; abc_returned_atomic: string | null;
          }>(
            "SELECT lower(wallet_address) AS wallet_address,status,total_payout_usdg_atomic::text,reserved_usdg_atomic::text,return_tx_hash,return_block_number::text,abc_returned_atomic::text FROM abc_private.participant_cycles WHERE id=$1 FOR UPDATE",
            [payoutKey[1]],
          );
          const currentCycle = cycle.rows[0];
          const vaultAddress = process.env.ABC_PAYOUT_VAULT_ADDRESS ?? "";
          // Only requests targeting the configured vault require a matching participant cycle.
          const isVaultRequest = /^0x[0-9a-f]{40}$/i.test(vaultAddress) &&
            request.to.toLowerCase() === vaultAddress.toLowerCase();
          let validVaultCall = !isVaultRequest;
          try {
            if (isVaultRequest && currentCycle &&
                request.chainId === 4663 && request.valueWei === 0n &&
                (currentCycle.status === "PAYOUT_QUEUED" || currentCycle.status === "CANCEL_PENDING")) {
              const decoded = decodeFunctionData({
                abi: ABC_RECIPIENT_TREASURY_VAULT_ABI,
                data: request.data as Hex,
              });
              if (decoded.functionName === "executePayout") {
                const [recipient, amount, payoutId, nonce, expiry, signature] = decoded.args;
                const expectedPayoutId = keccak256(toHex("ABC:participant-cycle-payout:" + payoutKey[1]));
                validVaultCall = recipient.toLowerCase() === currentCycle.wallet_address &&
                  amount === request.amountUsdGAtomic &&
                  amount === BigInt(currentCycle.total_payout_usdg_atomic) &&
                  currentCycle.reserved_usdg_atomic !== null &&
                  BigInt(currentCycle.reserved_usdg_atomic) >= amount &&
                  currentCycle.return_tx_hash !== null && currentCycle.return_block_number !== null &&
                  currentCycle.abc_returned_atomic !== null && BigInt(currentCycle.abc_returned_atomic) > 0n &&
                  payoutId.toLowerCase() === expectedPayoutId.toLowerCase() &&
                  nonce === BigInt(expectedPayoutId) &&
                  expiry > BigInt(Math.floor(Date.now() / 1000)) &&
                  expiry <= BigInt(Math.floor(Date.now() / 1000) + 300) &&
                  signature.length === 132 && request.expiresAtMs > Date.now() &&
                  request.expiresAtMs <= Date.now() + 300_000;
              }
            }
          } catch {
            validVaultCall = false;
          }
          if (!validVaultCall) {
            await client.query("ROLLBACK");
            return "CONFLICT";
          }
          // A RESERVED row is created before signing. Broadcasting cannot begin
          // until markSubmitted persists the deterministic transaction hash, so
          // an abandoned reservation older than ten minutes is safe to release.
          // SUBMITTED rows are never expired here: receipt reconciliation owns them.
          await client.query(
            `UPDATE abc_private.execution_journal
                SET status = 'FAILED',
                    failure_reason = 'Abandoned pre-broadcast reservation expired; safe to retry',
                    updated_at = clock_timestamp()
              WHERE (idempotency_key = $1 OR idempotency_key LIKE $2)
                AND status = 'RESERVED'
                AND updated_at < clock_timestamp() - INTERVAL '10 minutes'`,
            [quoteKey, quoteKey + ":%"],
          );
          const activePayout = await client.query<{ idempotency_key: string }>(
            `SELECT idempotency_key
               FROM abc_private.execution_journal
              WHERE (idempotency_key = $1 OR idempotency_key LIKE $2)
                AND idempotency_key <> $3
                AND status IN ('RESERVED', 'SUBMITTED')
              FOR UPDATE`,
            [quoteKey, quoteKey + ":%", key],
          );
          if (activePayout.rows.length > 0) {
            await client.query("ROLLBACK");
            return "CONFLICT";
          }
        }
        const inserted = await client.query<{ idempotency_key: string }>(
          `INSERT INTO abc_private.execution_journal
             (idempotency_key, request_hash, request_payload, status)
           VALUES ($1, $2, $3::jsonb, 'RESERVED')
           ON CONFLICT (idempotency_key) DO NOTHING
           RETURNING idempotency_key`,
          [key, requestHash, JSON.stringify({ chainId: request.chainId, to: request.to, data: request.data, valueWei: request.valueWei.toString(), gasLimit: request.gasLimit.toString(), maxFeePerGasWei: request.maxFeePerGasWei.toString(), maxPriorityFeePerGasWei: request.maxPriorityFeePerGasWei.toString(), nonce: request.nonce.toString(), amountUsdGAtomic: request.amountUsdGAtomic.toString(), expiresAtMs: request.expiresAtMs, idempotencyKey: request.idempotencyKey })],
        );
        if (inserted.rows.length === 1) {
          await client.query("COMMIT");
          return "RESERVED";
        }
        const existing = await client.query<{ request_hash: string; status: string }>(
          `SELECT request_hash, status
             FROM abc_private.execution_journal
            WHERE idempotency_key = $1
            FOR UPDATE`,
          [key],
        );
        const row = existing.rows[0];
        if (!row || row.request_hash !== requestHash) {
          await client.query("ROLLBACK");
          return "CONFLICT";
        }
        await client.query("COMMIT");
        return row.status === "SUBMITTED" ? "ALREADY_SUBMITTED" : "CONFLICT";
      } catch (error) {
        try { await client.query("ROLLBACK"); } catch { /* preserve original error */ }
        throw error;
      } finally {
        client.release();
      }
    },

    async markSubmitted(key, transactionHash) {
      if (!/^0x[0-9a-f]{64}$/i.test(transactionHash)) {
        throw new Error("Invalid transaction hash for execution journal");
      }
      const client = await pool.connect();
      try {
        const result = await client.query(
          `UPDATE abc_private.execution_journal
              SET status = 'SUBMITTED', transaction_hash = $2,
                  failure_reason = NULL, submitted_at = clock_timestamp(),
                  updated_at = clock_timestamp()
            WHERE idempotency_key = $1 AND status = 'RESERVED'`,
          [key, transactionHash],
        );
        if (result.rowCount !== 1) throw new Error("Execution journal reservation is missing or no longer active");
      } finally { client.release(); }
    },

    async markFailed(key, reason) {
      const safeReason = reason.slice(0, 2_000);
      const client = await pool.connect();
      try {
        const result = await client.query(
          `UPDATE abc_private.execution_journal
              SET status = 'FAILED', failure_reason = $2,
                  updated_at = clock_timestamp()
            WHERE idempotency_key = $1 AND status = 'RESERVED'`,
          [key, safeReason || "Unknown execution failure"],
        );
        if (result.rowCount !== 1) throw new Error("Execution journal reservation is missing or no longer active");
      } finally { client.release(); }
    },
  };
}
