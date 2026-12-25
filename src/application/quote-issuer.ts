import { randomUUID } from "node:crypto";
import { evaluateOpportunity } from "../domain/profitability.js";

export interface SqlResult<Row> {
  rows: Row[];
  rowCount: number | null;
}
export interface SqlClient {
  query<Row = Record<string, unknown>>(sql: string, values?: readonly unknown[]): Promise<SqlResult<Row>>;
  release(): void;
}
export interface SqlPool {
  connect(): Promise<SqlClient>;
}
export interface PersistentQuoteRequest {
  id: string;
  wallet: string;
  queueEntryId: string;
  purchaseCostUsdG: bigint;
  buybackAmountUsdG: bigint;
  abcQuantityAtomic: bigint;
  executionCostsUsdG: bigint;
  ttlMs: number;
  analysisEvidence: Record<string, unknown>;
}
export interface PersistentQuotePolicy {
  maxRolling24hUsdGAtomic: bigint;
  minimumNetReturnBps: bigint;
  maximumNetReturnBps: bigint;
  maximumQuoteTtlMs: number;
}
export interface PersistentQuote {
  id: string;
  wallet: string;
  purchaseCostUsdG: bigint;
  buybackAmountUsdG: bigint;
  abcQuantityAtomic: bigint;
  issuedAt: Date;
  expiresAt: Date;
  netReturnUsdG: bigint;
  netReturnBps: bigint;
}
interface TraderRow { id: string; }
interface QueueRow { id: string; status: string; }
interface ClockRow { now_at: Date; }
interface UsageRow { used_usdg: string; }
interface QuoteRow {
  id: string;
  issued_at: Date;
  expires_at: Date;
  net_return_usdg_atomic: string;
  net_return_bps: number;
}

/**
 * Production quote issuance. All checks and writes run on one PostgreSQL
 * transaction using the same lock order as the isolated database tests:
 * trader row, treasury singleton, then queue entry.
 */
export async function issuePersistentQuote(
  pool: SqlPool,
  request: PersistentQuoteRequest,
  policy: PersistentQuotePolicy,
): Promise<PersistentQuote> {
  const wallet = request.wallet.trim().toLowerCase();
  if (!request.id || !wallet || !request.queueEntryId) throw new Error("Quote, wallet and queue identities are required");
  if (request.purchaseCostUsdG <= 0n || request.buybackAmountUsdG <= 0n ||
      request.abcQuantityAtomic <= 0n || request.executionCostsUsdG < 0n) {
    throw new Error("Invalid quote atomic amounts");
  }
  if (!Number.isSafeInteger(request.ttlMs) || request.ttlMs <= 0 ||
      request.ttlMs > policy.maximumQuoteTtlMs) throw new Error("Invalid quote expiry");
  if (typeof policy.maxRolling24hUsdGAtomic !== "bigint" || policy.maxRolling24hUsdGAtomic <= 0n) {
    throw new Error("Rolling wallet limit must be a positive configured USDG atomic-unit bigint");
  }
  if (policy.minimumNetReturnBps < 0n || policy.maximumNetReturnBps < policy.minimumNetReturnBps) {
    throw new Error("Invalid net return policy");
  }

  const client = await pool.connect();
  let transactionOpen = false;
  try {
    await client.query("BEGIN ISOLATION LEVEL READ COMMITTED");
    transactionOpen = true;

    const traderResult = await client.query<TraderRow>(
      "SELECT id FROM abc_private.traders WHERE wallet_address = $1 AND status = 'ACTIVE' FOR UPDATE",
      [wallet],
    );
    const trader = traderResult.rows[0];
    if (!trader) throw new Error("Active trader wallet not found");

    const treasuryResult = await client.query<{ singleton: boolean }>(
      "SELECT singleton FROM abc_private.treasury_state WHERE singleton = true FOR UPDATE",
    );
    if (!treasuryResult.rows[0]) throw new Error("ABC treasury state is not initialized");

    const queueResult = await client.query<QueueRow>(
      "SELECT id, status FROM abc_private.queue_entries WHERE id = $1 AND trader_id = $2 FOR UPDATE",
      [request.queueEntryId, trader.id],
    );
    const queue = queueResult.rows[0];
    if (!queue || queue.status !== "ANALYSIS") {
      throw new Error("Queue entry is not ready for quote issuance");
    }

    // Capture database wall-clock time only after locks have been acquired.
    const clockResult = await client.query<ClockRow>("SELECT clock_timestamp() AS now_at");
    const now = clockResult.rows[0]?.now_at;
    if (!(now instanceof Date) || Number.isNaN(now.getTime())) throw new Error("Database clock unavailable");

    const usageResult = await client.query<UsageRow>(
      `SELECT COALESCE(sum(purchase_cost_usdg_atomic), 0)::text AS used_usdg
         FROM abc_private.quotes
        WHERE trader_id = $1
          AND issued_at > $2::timestamptz - interval '24 hours'
          AND issued_at <= $2::timestamptz
          AND (
            status IN ('ACCEPTED', 'SETTLED')
            OR (status = 'ISSUED' AND expires_at > $2::timestamptz)
          )`,
      [trader.id, now],
    );
    const used = BigInt(usageResult.rows[0]?.used_usdg ?? "0");
    if (used + request.purchaseCostUsdG > policy.maxRolling24hUsdGAtomic) {
      throw new Error("Rolling 24-hour USDG wallet limit exceeded");
    }

    const expiresAt = new Date(now.getTime() + request.ttlMs);
    const profitability = evaluateOpportunity({
      purchaseCostUsdG: request.purchaseCostUsdG,
      buybackProceedsUsdG: request.buybackAmountUsdG,
      executionCostsUsdG: request.executionCostsUsdG,
      quoteExpiresAt: expiresAt.getTime(),
    }, now.getTime(), policy.minimumNetReturnBps, policy.maximumNetReturnBps);
    if (!profitability.eligible) throw new Error(profitability.reason);

    const quoteResult = await client.query<QuoteRow>(
      `INSERT INTO abc_private.quotes (
         id, queue_entry_id, trader_id, status,
         purchase_cost_usdg_atomic, buyback_amount_usdg_atomic,
         abc_quantity_atomic, execution_costs_usdg_atomic,
         net_return_usdg_atomic, net_return_bps,
         issued_at, expires_at, analysis_evidence
       )
       VALUES ($1, $2, $3, 'ISSUED', $4, $5, $6, $7, $8, $9, $10, $11, $12::jsonb)
       RETURNING id, issued_at, expires_at, net_return_usdg_atomic, net_return_bps`,
      [
        request.id, request.queueEntryId, trader.id,
        request.purchaseCostUsdG.toString(), request.buybackAmountUsdG.toString(),
        request.abcQuantityAtomic.toString(), request.executionCostsUsdG.toString(),
        profitability.netReturnUsdG.toString(), Number(profitability.netReturnBps),
        now, expiresAt, JSON.stringify(request.analysisEvidence),
      ],
    );
    const quote = quoteResult.rows[0];
    if (!quote) throw new Error("Quote insert returned no row");

    const reserveResult = await client.query(
      `UPDATE abc_private.treasury_state
          SET buyback_available_usdg = buyback_available_usdg - $1,
              buyback_committed_usdg = buyback_committed_usdg + $1,
              updated_at = clock_timestamp()
        WHERE singleton = true AND buyback_available_usdg >= $1
        RETURNING singleton`,
      [request.buybackAmountUsdG.toString()],
    );
    if (reserveResult.rowCount !== 1) throw new Error("Insufficient uncommitted USDG treasury reserve");

    await client.query(
      "INSERT INTO abc_private.quote_reservations(quote_id, amount_usdg_atomic) VALUES ($1, $2)",
      [quote.id, request.buybackAmountUsdG.toString()],
    );

    const journalId = randomUUID();
    await client.query(
      `INSERT INTO abc_private.treasury_ledger
         (journal_id, account, delta_usdg_atomic, event_type, reference_id, idempotency_key)
       VALUES
         ($1, 'BUYBACK_AVAILABLE', $2, 'QUOTE_RESERVATION', $3, $4),
         ($1, 'BUYBACK_COMMITTED', $5, 'QUOTE_RESERVATION', $3, $6)`,
      [
        journalId, (-request.buybackAmountUsdG).toString(), quote.id,
        `quote-reservation:${quote.id}:BUYBACK_AVAILABLE`,
        request.buybackAmountUsdG.toString(),
        `quote-reservation:${quote.id}:BUYBACK_COMMITTED`,
      ],
    );

    const queueUpdate = await client.query(
      "UPDATE abc_private.queue_entries SET status = 'QUOTED' WHERE id = $1 AND trader_id = $2 AND status = 'ANALYSIS'",
      [request.queueEntryId, trader.id],
    );
    if (queueUpdate.rowCount !== 1) throw new Error("Queue entry changed during quote issuance");

    await client.query("COMMIT");
    transactionOpen = false;
    return {
      id: quote.id,
      wallet,
      purchaseCostUsdG: request.purchaseCostUsdG,
      buybackAmountUsdG: request.buybackAmountUsdG,
      abcQuantityAtomic: request.abcQuantityAtomic,
      issuedAt: quote.issued_at,
      expiresAt: quote.expires_at,
      netReturnUsdG: BigInt(quote.net_return_usdg_atomic),
      netReturnBps: BigInt(quote.net_return_bps),
    };
  } catch (error) {
    if (transactionOpen) {
      try { await client.query("ROLLBACK"); } catch { /* preserve the original failure */ }
    }
    throw error;
  } finally {
    client.release();
  }
}
