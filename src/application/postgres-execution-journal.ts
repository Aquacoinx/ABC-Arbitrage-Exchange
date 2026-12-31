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
