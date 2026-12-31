import type { SqlPool } from "./quote-issuer.js";
import type { RpcTransport } from "./pons-v4-readonly-provider.js";
import { createExecutionReceiptVerifier } from "./execution-receipt-verifier.js";
import type { ExecutionRequest } from "./execution-controller.js";

interface PendingExecutionRow {
  id: string;
  idempotency_key: string;
  transaction_hash: string;
  request_payload: Record<string, unknown> | null;
}
const DECIMAL = /^(0|[1-9][0-9]*)$/;
const ADDRESS = /^0x[0-9a-f]{40}$/i;
const HEX_DATA = /^0x(?:[0-9a-f]{2})+$/i;

/** Reconciles submitted wallet transactions using read-only chain data only. */
export async function reconcileSubmittedExecutions(
  pool: SqlPool,
  rpc: RpcTransport,
  limit = 50,
  transactionHash?: string,
): Promise<{ scanned: number; finalized: number; pending: number; rejected: number }> {
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
    throw new Error("Invalid execution reconciliation batch size");
  }
  if (transactionHash !== undefined && !/^0x[0-9a-f]{64}$/i.test(transactionHash)) {
    throw new Error("Invalid execution reconciliation transaction hash");
  }
  const verifier = createExecutionReceiptVerifier(rpc);
  const client = await pool.connect();
  let scanned = 0, finalized = 0, pending = 0, rejected = 0;
  try {
    const result = await client.query<PendingExecutionRow>(
      `SELECT j.id, j.idempotency_key, j.transaction_hash, j.request_payload
         FROM abc_private.execution_journal j
         LEFT JOIN abc_private.execution_receipt_reconciliations r
           ON r.execution_journal_id = j.id
        WHERE j.status = 'SUBMITTED'
          AND NOT (j.idempotency_key LIKE 'abc-payout:%' AND lower(coalesce(j.request_payload->>'to','')) = lower(coalesce($3::text,'')))
          AND j.transaction_hash IS NOT NULL
          AND j.request_payload IS NOT NULL
          AND r.execution_journal_id IS NULL
          AND ($2::text IS NULL OR lower(j.transaction_hash) = lower($2))
        ORDER BY j.submitted_at ASC
        LIMIT $1`,
      [limit, transactionHash ?? null, process.env.ABC_PAYOUT_VAULT_ADDRESS ?? null],
    );
    for (const row of result.rows) {
      scanned++;
      try {
        const p = row.request_payload;
        if (!p || p.idempotencyKey !== row.idempotency_key ||
            p.chainId !== 4663 || typeof p.to !== "string" || !ADDRESS.test(p.to) ||
            typeof p.data !== "string" || !HEX_DATA.test(p.data) ||
            !["valueWei", "gasLimit", "maxFeePerGasWei", "maxPriorityFeePerGasWei", "nonce", "amountUsdGAtomic"]
              .every((field) => typeof p[field] === "string" && DECIMAL.test(p[field] as string)) ||
            typeof p.expiresAtMs !== "number" || !Number.isSafeInteger(p.expiresAtMs)) {
          rejected++;
          continue;
        }
        const request: ExecutionRequest = {
          chainId: 4663,
          to: p.to,
          data: p.data,
          valueWei: BigInt(p.valueWei as string),
          gasLimit: BigInt(p.gasLimit as string),
          maxFeePerGasWei: BigInt(p.maxFeePerGasWei as string),
          maxPriorityFeePerGasWei: BigInt(p.maxPriorityFeePerGasWei as string),
          nonce: BigInt(p.nonce as string),
          amountUsdGAtomic: BigInt(p.amountUsdGAtomic as string),
          expiresAtMs: p.expiresAtMs,
          idempotencyKey: row.idempotency_key,
        };
        const receipt = await verifier.verify({ transactionHash: row.transaction_hash, request });
        await client.query(
          `INSERT INTO abc_private.execution_receipt_reconciliations
             (execution_journal_id, transaction_hash, receipt_evidence)
           VALUES ($1, $2, $3::jsonb)
           ON CONFLICT (execution_journal_id) DO NOTHING`,
          [row.id, row.transaction_hash, JSON.stringify(receipt)],
        );
        finalized++;
      } catch {
        // Missing, pending, reverted, mismatched or unfinalized transactions stay
        // submitted and are retried on the next scheduled reconciliation.
        pending++;
      }
    }
    return { scanned, finalized, pending, rejected };
  } finally {
    client.release();
  }
}
