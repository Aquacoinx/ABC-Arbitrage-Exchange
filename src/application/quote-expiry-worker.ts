import { randomUUID } from "node:crypto";
import type { SqlPool } from "./quote-issuer.js";

interface ExpiredQuoteRow {
  id: string;
  trader_id: string;
  queue_entry_id: string;
  quote_status: string;
  reservation_status: string;
  amount_usdg_atomic: string;
  is_expired: boolean;
}
export interface ExpiredQuoteBatchResult { scanned: number; released: string[]; }

/** Releases one expired quote's reserved USDG exactly once, in one transaction. */
export async function releaseExpiredQuoteReservation(pool: SqlPool, quoteId: string): Promise<boolean> {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(quoteId)) {
    throw new Error("A valid quote identity is required");
  }
  const lookup = await pool.connect();
  let traderId: string | undefined;
  try {
    const result = await lookup.query<{ trader_id: string }>(
      "SELECT trader_id FROM abc_private.quotes WHERE id = $1", [quoteId],
    );
    traderId = result.rows[0]?.trader_id;
  } finally { lookup.release(); }
  if (!traderId) return false;

  const client = await pool.connect();
  let open = false;
  try {
    await client.query("BEGIN ISOLATION LEVEL READ COMMITTED"); open = true;
    // Match quote issuance lock order: trader, treasury, quote/reservation, queue.
    const trader = await client.query(
      "SELECT id FROM abc_private.traders WHERE id = $1 FOR UPDATE", [traderId],
    );
    if (!trader.rows[0]) {
      await client.query("COMMIT"); open = false; return false;
    }
    const treasury = await client.query(
      "SELECT singleton FROM abc_private.treasury_state WHERE singleton = true FOR UPDATE",
    );
    if (!treasury.rows[0]) throw new Error("ABC treasury state is not initialized");

    const selected = await client.query<ExpiredQuoteRow>(
      `SELECT q.id, q.trader_id, q.queue_entry_id, q.status AS quote_status,
              qr.status AS reservation_status, qr.amount_usdg_atomic::text,
              q.expires_at <= clock_timestamp() - interval '10 minutes' AS is_expired
         FROM abc_private.quotes q
         JOIN abc_private.quote_reservations qr ON qr.quote_id = q.id
        WHERE q.id = $1 AND q.trader_id = $2
        FOR UPDATE OF q, qr`,
      [quoteId, traderId],
    );
    const row = selected.rows[0];
    if (!row || row.quote_status !== "ISSUED" ||
        row.reservation_status !== "ACTIVE" || row.is_expired !== true) {
      await client.query("COMMIT"); open = false; return false;
    }

    const amount = BigInt(row.amount_usdg_atomic);
    const quote = await client.query(
      "UPDATE abc_private.quotes SET status = 'EXPIRED' WHERE id = $1 AND status = 'ISSUED' AND expires_at <= clock_timestamp() - interval '10 minutes' RETURNING id",
      [quoteId],
    );
    const reservation = await client.query(
      "UPDATE abc_private.quote_reservations SET status = 'RELEASED', resolved_at = clock_timestamp() WHERE quote_id = $1 AND status = 'ACTIVE' RETURNING id",
      [quoteId],
    );
    if (quote.rowCount !== 1 || reservation.rowCount !== 1) {
      throw new Error("Expired quote reservation changed concurrently; transaction rolled back");
    }
    const restored = await client.query(
      `UPDATE abc_private.treasury_state
          SET buyback_available_usdg = buyback_available_usdg + $1,
              buyback_committed_usdg = buyback_committed_usdg - $1,
              updated_at = clock_timestamp()
        WHERE singleton = true AND buyback_committed_usdg >= $1
        RETURNING singleton`,
      [amount.toString()],
    );
    if (restored.rowCount !== 1) throw new Error("Committed treasury reserve cannot cover expired quote release");

    const journalId = randomUUID();
    await client.query(
      `INSERT INTO abc_private.treasury_ledger
         (journal_id, account, delta_usdg_atomic, event_type, reference_id, idempotency_key)
       VALUES
         ($1, 'BUYBACK_AVAILABLE', $2, 'RESERVATION_RELEASE', $3, $4),
         ($1, 'BUYBACK_COMMITTED', $5, 'RESERVATION_RELEASE', $3, $6)`,
      [journalId, amount.toString(), quoteId,
       `quote-expiry-release:${quoteId}:BUYBACK_AVAILABLE`,
       (-amount).toString(), `quote-expiry-release:${quoteId}:BUYBACK_COMMITTED`],
    );
    const queue = await client.query(
      "UPDATE abc_private.queue_entries SET status = 'ANALYSIS' WHERE id = $1 AND trader_id = $2 AND status = 'QUOTED' RETURNING id",
      [row.queue_entry_id, traderId],
    );
    if (queue.rowCount !== 1) {
      throw new Error("Quoted queue entry could not be returned to analysis; transaction rolled back");
    }
    await client.query("COMMIT"); open = false;
    return true;
  } catch (error) {
    if (open) { try { await client.query("ROLLBACK"); } catch { /* preserve original failure */ } }
    throw error;
  } finally { client.release(); }
}

/** Processes a bounded batch; safe to invoke repeatedly from an external scheduler. */
export async function releaseExpiredQuoteReservations(
  pool: SqlPool, batchSize = 100,
): Promise<ExpiredQuoteBatchResult> {
  if (!Number.isSafeInteger(batchSize) || batchSize < 1 || batchSize > 1000) {
    throw new Error("Expiry batch size must be between 1 and 1000");
  }
  const client = await pool.connect();
  let candidates: string[];
  try {
    const result = await client.query<{ id: string }>(
      `SELECT q.id
         FROM abc_private.quotes q
         JOIN abc_private.quote_reservations qr ON qr.quote_id = q.id
        WHERE q.status = 'ISSUED' AND qr.status = 'ACTIVE'
          AND q.expires_at <= clock_timestamp() - interval '10 minutes'
        ORDER BY q.expires_at, q.id
        LIMIT $1`,
      [batchSize],
    );
    candidates = result.rows.map(row => row.id);
  } finally { client.release(); }
  const released: string[] = [];
  for (const id of candidates) {
    if (await releaseExpiredQuoteReservation(pool, id)) released.push(id);
  }
  return { scanned: candidates.length, released };
}
