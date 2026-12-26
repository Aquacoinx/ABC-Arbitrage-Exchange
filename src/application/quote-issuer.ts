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
interface QueueRow { id: string; status: string; waiting_period_ms: string; waiting_started_at: Date | null; }
interface ClockRow { now_at: Date; }
interface UsageRow { used_usdg: string; }
interface QuoteRow {
  id: string;
  issued_at: Date;
  expires_at: Date;
  purchase_cost_usdg_atomic: string;
  buyback_amount_usdg_atomic: string;
  abc_quantity_atomic: string;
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
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(request.id) ||
      !wallet || !request.queueEntryId) throw new Error("Quote UUID, wallet and queue identities are required");
  if (request.purchaseCostUsdG <= 0n || request.buybackAmountUsdG <= 0n ||
      request.abcQuantityAtomic <= 0n || request.executionCostsUsdG < 0n) {
    throw new Error("Invalid quote atomic amounts");
  }
  if (!Number.isSafeInteger(request.ttlMs) || request.ttlMs <= 0 ||
      request.ttlMs > policy.maximumQuoteTtlMs) throw new Error("Invalid quote expiry");
  if (typeof policy.maxRolling24hUsdGAtomic !== "bigint" || policy.maxRolling24hUsdGAtomic <= 0n) {
    throw new Error("Rolling wallet limit must be a positive configured USDG atomic-unit bigint");
  }
  if (!Number.isSafeInteger(policy.maximumQuoteTtlMs) || policy.maximumQuoteTtlMs <= 0 ||
      policy.minimumNetReturnBps < 0n || policy.maximumNetReturnBps < policy.minimumNetReturnBps ||
      policy.maximumNetReturnBps > 2_147_483_647n) {
    throw new Error("Invalid quote policy");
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

    // Keep an expired quote's reserve locked for a 10-minute finality-submission
    // grace period. The settlement verifier still requires both participant
    // transactions to have occurred before the quote's original expires_at.
    const staleReservations = await client.query<{ quote_id: string; queue_entry_id: string; amount_usdg_atomic: string }>(
      `WITH eligible AS (
         SELECT q.id, q.queue_entry_id, qr.amount_usdg_atomic
           FROM abc_private.quotes q
           JOIN abc_private.quote_reservations qr ON qr.quote_id = q.id
          WHERE q.status = 'ISSUED' AND qr.status = 'ACTIVE'
            AND q.expires_at <= clock_timestamp() - interval '10 minutes'
          FOR UPDATE OF q, qr
       ),
       expired AS (
         UPDATE abc_private.quotes q
            SET status = 'EXPIRED'
           FROM eligible e
          WHERE q.id = e.id
          RETURNING q.id, q.queue_entry_id
       ),
       released AS (
         UPDATE abc_private.quote_reservations qr
            SET status = 'RELEASED', resolved_at = clock_timestamp()
           FROM eligible e
           JOIN expired x ON x.id = e.id
          WHERE qr.quote_id = e.id
          RETURNING qr.quote_id, e.queue_entry_id, e.amount_usdg_atomic
       )
       SELECT quote_id, queue_entry_id, amount_usdg_atomic::text FROM released`,
    );
    if (staleReservations.rows.length > 0) {
      const releaseTotal = staleReservations.rows.reduce((sum, row) => sum + BigInt(row.amount_usdg_atomic), 0n);
      const treasuryRelease = await client.query(
        `UPDATE abc_private.treasury_state
            SET buyback_available_usdg = buyback_available_usdg + $1,
                buyback_committed_usdg = buyback_committed_usdg - $1,
                updated_at = clock_timestamp()
          WHERE singleton = true AND buyback_committed_usdg >= $1
          RETURNING singleton`,
        [releaseTotal.toString()],
      );
      if (treasuryRelease.rowCount !== 1) throw new Error("Expired quote reserve release exceeded committed treasury funds");
      for (const row of staleReservations.rows) {
        const journalId = randomUUID();
        const amount = BigInt(row.amount_usdg_atomic);
        await client.query(
          `INSERT INTO abc_private.treasury_ledger
             (journal_id,account,delta_usdg_atomic,event_type,reference_id,idempotency_key)
           VALUES
             ($1,'BUYBACK_AVAILABLE',$2,'RESERVATION_RELEASE',$3,$4),
             ($1,'BUYBACK_COMMITTED',$5,'RESERVATION_RELEASE',$3,$6)`,
          [
            journalId, amount.toString(), row.quote_id,
            `quote-expiry-release:${row.quote_id}:BUYBACK_AVAILABLE`,
            (-amount).toString(), `quote-expiry-release:${row.quote_id}:BUYBACK_COMMITTED`,
          ],
        );
        await client.query(
          `UPDATE abc_private.queue_entries
              SET status='ANALYSIS'
            WHERE id=$1 AND status='QUOTED'`,
          [row.queue_entry_id],
        );
      }
      // Persist cleanup separately. A retry of the same expired quote is
      // intentionally rejected below; it must not roll back released reserves.
      await client.query("COMMIT");
      transactionOpen = false;
      await client.query("BEGIN ISOLATION LEVEL READ COMMITTED");
      transactionOpen = true;
      const relockedTrader = await client.query<TraderRow>(
        "SELECT id FROM abc_private.traders WHERE id = $1 AND wallet_address = $2 AND status = 'ACTIVE' FOR UPDATE",
        [trader.id, wallet],
      );
      if (!relockedTrader.rows[0]) throw new Error("Active trader wallet changed during expired-reservation cleanup");
      const relockedTreasury = await client.query<{ singleton: boolean }>(
        "SELECT singleton FROM abc_private.treasury_state WHERE singleton = true FOR UPDATE",
      );
      if (!relockedTreasury.rows[0]) throw new Error("ABC treasury state is not initialized");
    }

    // Idempotent retry after a lost commit response: return the already-issued
    // quote only when its identity, queue, amounts and active reserve all match.
    const existingResult = await client.query<QuoteRow & {
      queue_entry_id: string;
      reservation_status: string;
      quote_status: string;
      execution_costs_usdg_atomic: string;
      evidence_matches: boolean;
      ttl_matches: boolean;
      is_unexpired: boolean;
    }>(
      `SELECT q.id, q.queue_entry_id, q.issued_at, q.expires_at,
              q.purchase_cost_usdg_atomic::text, q.buyback_amount_usdg_atomic::text,
              q.abc_quantity_atomic::text, q.execution_costs_usdg_atomic::text,
              q.net_return_usdg_atomic::text, q.net_return_bps,
              q.status AS quote_status, qr.status AS reservation_status,
              q.analysis_evidence = $4::jsonb AS evidence_matches,
              q.expires_at = q.issued_at + ($3::bigint * interval '1 millisecond') AS ttl_matches,
              q.expires_at + interval '10 minutes' > clock_timestamp() AS is_unexpired
         FROM abc_private.quotes q
         JOIN abc_private.quote_reservations qr ON qr.quote_id = q.id
        WHERE q.id = $1 AND q.trader_id = $2
        FOR UPDATE OF q, qr`,
      [request.id, trader.id, request.ttlMs, JSON.stringify(request.analysisEvidence)],
    );
    const existing = existingResult.rows[0];
    if (existing) {
      if (existing.queue_entry_id !== request.queueEntryId ||
          existing.purchase_cost_usdg_atomic !== request.purchaseCostUsdG.toString() ||
          existing.buyback_amount_usdg_atomic !== request.buybackAmountUsdG.toString() ||
          existing.abc_quantity_atomic !== request.abcQuantityAtomic.toString() ||
          existing.execution_costs_usdg_atomic !== request.executionCostsUsdG.toString() ||
          existing.evidence_matches !== true || existing.ttl_matches !== true) {
        throw new Error("Quote identity already exists with different immutable terms");
      }
      if (existing.quote_status !== "ISSUED" || existing.reservation_status !== "ACTIVE") {
        throw new Error("Quote identity already exists in a non-retryable state");
      }
      if (!existing.is_unexpired) {
        const expired = await client.query(
          `UPDATE abc_private.quotes
              SET status = 'EXPIRED'
            WHERE id = $1 AND status = 'ISSUED' AND expires_at <= clock_timestamp()
            RETURNING id`,
          [existing.id],
        );
        const released = await client.query<{ amount_usdg_atomic: string }>(
          `UPDATE abc_private.quote_reservations
              SET status = 'RELEASED', resolved_at = clock_timestamp()
            WHERE quote_id = $1 AND status = 'ACTIVE'
            RETURNING amount_usdg_atomic::text`,
          [existing.id],
        );
        if (expired.rowCount !== 1 || released.rowCount !== 1) {
          throw new Error("Expired quote release lost its state transition; transaction rolled back");
        }
        const amount = released.rows[0]!.amount_usdg_atomic;
        const treasuryRelease = await client.query(
          `UPDATE abc_private.treasury_state
              SET buyback_available_usdg = buyback_available_usdg + $1,
                  buyback_committed_usdg = buyback_committed_usdg - $1,
                  updated_at = clock_timestamp()
            WHERE singleton = true AND buyback_committed_usdg >= $1
            RETURNING singleton`,
          [amount],
        );
        if (treasuryRelease.rowCount !== 1) {
          throw new Error("Committed treasury reserve cannot cover expired quote release");
        }
        const journalId = randomUUID();
        await client.query(
          `INSERT INTO abc_private.treasury_ledger
             (journal_id, account, delta_usdg_atomic, event_type, reference_id, idempotency_key)
           VALUES
             ($1, 'BUYBACK_AVAILABLE', $2, 'RESERVATION_RELEASE', $3, $4),
             ($1, 'BUYBACK_COMMITTED', $5, 'RESERVATION_RELEASE', $3, $6)`,
          [
            journalId, amount, existing.id,
            `quote-expiry-release:${existing.id}:BUYBACK_AVAILABLE`,
            (-BigInt(amount)).toString(),
            `quote-expiry-release:${existing.id}:BUYBACK_COMMITTED`,
          ],
        );
        await client.query(
          `UPDATE abc_private.queue_entries
              SET status = 'ANALYSIS'
            WHERE id = $1 AND trader_id = $2 AND status = 'QUOTED'`,
          [existing.queue_entry_id, trader.id],
        );
        await client.query("COMMIT");
        transactionOpen = false;
        throw new Error("Quote expired; its treasury reservation was released. Issue a new quote with a new identity.");
      }
      await client.query("COMMIT");
      transactionOpen = false;
      return {
        id: existing.id, wallet,
        purchaseCostUsdG: BigInt(existing.purchase_cost_usdg_atomic),
        buybackAmountUsdG: BigInt(existing.buyback_amount_usdg_atomic),
        abcQuantityAtomic: BigInt(existing.abc_quantity_atomic),
        issuedAt: existing.issued_at, expiresAt: existing.expires_at,
        netReturnUsdG: BigInt(existing.net_return_usdg_atomic),
        netReturnBps: BigInt(existing.net_return_bps),
      };
    }

    const reserveState = await client.query<{
      buyback_available_usdg: string;
      buyback_committed_usdg: string;
      operations_retained_usdg: string;
    }>(
      `SELECT buyback_available_usdg::text,buyback_committed_usdg::text,operations_retained_usdg::text
         FROM abc_private.treasury_state WHERE singleton=true`,
    );
    const reserves = reserveState.rows[0];
    const balanceEvidence = request.analysisEvidence.treasuryBalanceUsdGAtomic;
    if (!reserves || typeof balanceEvidence !== "string" || !/^\d+$/.test(balanceEvidence)) {
      throw new Error("Verified on-chain treasury balance evidence is missing");
    }
    const onchainBalance = BigInt(balanceEvidence);
    const accountedTreasuryFunds = BigInt(reserves.buyback_available_usdg) +
      BigInt(reserves.buyback_committed_usdg) + BigInt(reserves.operations_retained_usdg);
    if (onchainBalance < accountedTreasuryFunds || onchainBalance < request.buybackAmountUsdG) {
      throw new Error("On-chain USDG balance is below the accounted treasury reserves or required buyback amount");
    }

    const queueResult = await client.query<QueueRow>(
      "SELECT id, status, waiting_period_ms::text, waiting_started_at FROM abc_private.queue_entries WHERE id = $1 AND trader_id = $2 FOR UPDATE",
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
    const waitingMs = BigInt(queue.waiting_period_ms);
    if (waitingMs < 3_600_000n || waitingMs > 86_400_000n ||
        !(queue.waiting_started_at instanceof Date) ||
        now.getTime() < queue.waiting_started_at.getTime() + Number(waitingMs)) {
      throw new Error("Queue waiting period has not completed or is outside the 1–24 hour policy");
    }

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
