import { isValidTradeWaitingPeriod } from "../domain/queue.js";
import type { SqlClient, SqlPool } from "./quote-issuer.js";

export interface PersistentQueueEntry {
  id: string;
  traderId: string;
  status: "QUEUED" | "WAITING" | "ANALYSIS" | "QUOTED" | "CANCELLED" | "NO_SHOW" | "EXPIRED" | "COMPLETED";
  waitingPeriodMs: number;
  enqueuedAt: Date;
  waitingStartedAt: Date | null;
}

export interface EnqueueQueueRequest {
  traderId: string;
  waitingPeriodMs: number;
  idempotencyKey: string;
}

interface TraderRow { id: string; }
interface QueueRow {
  id: string;
  trader_id: string;
  status: PersistentQueueEntry["status"];
  waiting_period_ms: string;
  enqueued_at: Date;
  waiting_started_at: Date | null;
}

function toEntry(row: QueueRow): PersistentQueueEntry {
  return {
    id: row.id,
    traderId: row.trader_id,
    status: row.status,
    waitingPeriodMs: Number(row.waiting_period_ms),
    enqueuedAt: row.enqueued_at,
    waitingStartedAt: row.waiting_started_at,
  };
}

async function begin(client: SqlClient): Promise<void> {
  await client.query("BEGIN ISOLATION LEVEL READ COMMITTED");
}

async function rollback(client: SqlClient): Promise<void> {
  try { await client.query("ROLLBACK"); } catch { /* preserve the original error */ }
}

/** Adds one active queue entry for an existing, authenticated trader identity. */
export async function enqueueQueueEntry(
  pool: SqlPool,
  request: EnqueueQueueRequest,
): Promise<PersistentQueueEntry> {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(request.traderId)) {
    throw new Error("A valid trader identity is required");
  }
  if (!isValidTradeWaitingPeriod(request.waitingPeriodMs)) {
    throw new Error("Queue waiting period must be between 1 and 24 hours");
  }
  const key = request.idempotencyKey.trim();
  if (!key || key.length > 256) throw new Error("A queue idempotency key of 1–256 characters is required");

  const client = await pool.connect();
  let open = false;
  try {
    await begin(client); open = true;
    const trader = await client.query<TraderRow>(
      "SELECT id FROM abc_private.traders WHERE id = $1 AND status = 'ACTIVE' FOR UPDATE",
      [request.traderId],
    );
    if (!trader.rows[0]) throw new Error("Active trader not found");

    const prior = await client.query<QueueRow>(
      "SELECT id, trader_id, status, waiting_period_ms::text, enqueued_at, waiting_started_at FROM abc_private.queue_entries WHERE idempotency_key = $1 FOR UPDATE",
      [key],
    );
    if (prior.rows[0]) {
      const row = prior.rows[0];
      if (row.trader_id !== request.traderId || Number(row.waiting_period_ms) !== request.waitingPeriodMs) {
        throw new Error("Queue idempotency key already exists with different immutable terms");
      }
      await client.query("COMMIT"); open = false;
      return toEntry(row);
    }

    const inserted = await client.query<QueueRow>(
      `INSERT INTO abc_private.queue_entries
         (trader_id, status, waiting_period_ms, idempotency_key)
       VALUES ($1, 'QUEUED', $2, $3)
       RETURNING id, trader_id, status, waiting_period_ms::text, enqueued_at, waiting_started_at`,
      [request.traderId, request.waitingPeriodMs, key],
    );
    const row = inserted.rows[0];
    if (!row) throw new Error("Queue insert returned no row");
    await client.query("COMMIT"); open = false;
    return toEntry(row);
  } catch (error) {
    if (open) await rollback(client);
    if ((error as { code?: string })?.code === "23505") {
      throw new Error("Trader already has an active queue entry");
    }
    throw error;
  } finally {
    client.release();
  }
}

/**
 * Starts the oldest queued entry. The trader row is locked before the queue
 * row, matching the quote issuer's per-wallet lock order.
 */
export async function startNextQueueEntry(pool: SqlPool): Promise<PersistentQueueEntry | null> {
  const excluded = new Set<string>();
  for (let attempt = 0; attempt < 50; attempt += 1) {
    const candidates = await pool.connect();
    let candidate: { id: string; trader_id: string } | undefined;
    try {
      const result = await candidates.query<{ id: string; trader_id: string }>(
        `SELECT q.id, q.trader_id
           FROM abc_private.queue_entries q
           JOIN abc_private.traders t ON t.id = q.trader_id
          WHERE q.status = 'QUEUED' AND t.status = 'ACTIVE'
            AND NOT (q.id = ANY($1::uuid[]))
          ORDER BY q.enqueued_at, q.id
          LIMIT 1`,
        [[...excluded]],
      );
      candidate = result.rows[0];
    } finally {
      candidates.release();
    }
    if (!candidate) return null;

    const client = await pool.connect();
    let open = false;
    try {
      await begin(client); open = true;
      const trader = await client.query<TraderRow>(
        "SELECT id FROM abc_private.traders WHERE id = $1 AND status = 'ACTIVE' FOR UPDATE",
        [candidate.trader_id],
      );
      if (!trader.rows[0]) {
        await client.query("COMMIT"); open = false;
        excluded.add(candidate.id); continue;
      }
      const queue = await client.query<QueueRow>(
        "SELECT id, trader_id, status, waiting_period_ms::text, enqueued_at, waiting_started_at FROM abc_private.queue_entries WHERE id = $1 AND trader_id = $2 FOR UPDATE",
        [candidate.id, candidate.trader_id],
      );
      if (queue.rows[0]?.status !== "QUEUED") {
        await client.query("COMMIT"); open = false;
        excluded.add(candidate.id); continue;
      }
      const updated = await client.query<QueueRow>(
        `UPDATE abc_private.queue_entries
            SET status = 'WAITING', waiting_started_at = clock_timestamp()
          WHERE id = $1 AND trader_id = $2 AND status = 'QUEUED'
          RETURNING id, trader_id, status, waiting_period_ms::text, enqueued_at, waiting_started_at`,
        [candidate.id, candidate.trader_id],
      );
      const row = updated.rows[0];
      if (!row) throw new Error("Queue entry changed before waiting could start");
      await client.query("COMMIT"); open = false;
      return toEntry(row);
    } catch (error) {
      if (open) await rollback(client);
      throw error;
    } finally {
      client.release();
    }
  }
  throw new Error("Queue scheduler could not claim an entry after 50 concurrent changes");
}

/** Moves one waiting entry into analysis only after its full 1–24 hour wait. */
export async function advanceQueueEntryToAnalysis(
  pool: SqlPool,
  queueEntryId: string,
): Promise<PersistentQueueEntry | null> {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(queueEntryId)) {
    throw new Error("A valid queue entry identity is required");
  }
  const lookup = await pool.connect();
  let traderId: string | undefined;
  try {
    const result = await lookup.query<{ trader_id: string }>(
      "SELECT trader_id FROM abc_private.queue_entries WHERE id = $1",
      [queueEntryId],
    );
    traderId = result.rows[0]?.trader_id;
  } finally {
    lookup.release();
  }
  if (!traderId) return null;

  const client = await pool.connect();
  let open = false;
  try {
    await begin(client); open = true;
    const trader = await client.query<TraderRow>(
      "SELECT id FROM abc_private.traders WHERE id = $1 AND status = 'ACTIVE' FOR UPDATE",
      [traderId],
    );
    if (!trader.rows[0]) {
      await client.query("COMMIT"); open = false;
      return null;
    }
    const updated = await client.query<QueueRow>(
      `UPDATE abc_private.queue_entries
          SET status = 'ANALYSIS', analysis_started_at = clock_timestamp()
        WHERE id = $1 AND trader_id = $2 AND status = 'WAITING'
          AND waiting_started_at IS NOT NULL
          AND waiting_started_at + waiting_period_ms * interval '1 millisecond' <= clock_timestamp()
        RETURNING id, trader_id, status, waiting_period_ms::text, enqueued_at, waiting_started_at`,
      [queueEntryId, traderId],
    );
    const row = updated.rows[0];
    await client.query("COMMIT"); open = false;
    return row ? toEntry(row) : null;
  } catch (error) {
    if (open) await rollback(client);
    throw error;
  } finally {
    client.release();
  }
}

/** Cancels only pre-quote queue entries; quote reservations must use quote expiry/release. */
export async function cancelQueueEntry(pool: SqlPool, queueEntryId: string): Promise<boolean> {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(queueEntryId)) {
    throw new Error("A valid queue entry identity is required");
  }
  const lookup = await pool.connect();
  let traderId: string | undefined;
  try {
    const result = await lookup.query<{ trader_id: string }>(
      "SELECT trader_id FROM abc_private.queue_entries WHERE id = $1",
      [queueEntryId],
    );
    traderId = result.rows[0]?.trader_id;
  } finally {
    lookup.release();
  }
  if (!traderId) return false;

  const client = await pool.connect();
  let open = false;
  try {
    await begin(client); open = true;
    const trader = await client.query<TraderRow>(
      "SELECT id FROM abc_private.traders WHERE id = $1 FOR UPDATE",
      [traderId],
    );
    if (!trader.rows[0]) {
      await client.query("COMMIT"); open = false;
      return false;
    }
    const queue = await client.query<{ status: PersistentQueueEntry["status"] }>(
      "SELECT status FROM abc_private.queue_entries WHERE id = $1 AND trader_id = $2 FOR UPDATE",
      [queueEntryId, traderId],
    );
    const status = queue.rows[0]?.status;
    if (!status || !["QUEUED", "WAITING", "ANALYSIS"].includes(status)) {
      await client.query("COMMIT"); open = false;
      return false;
    }
    const updated = await client.query(
      "UPDATE abc_private.queue_entries SET status = 'CANCELLED' WHERE id = $1 AND trader_id = $2 AND status = $3",
      [queueEntryId, traderId, status],
    );
    await client.query("COMMIT"); open = false;
    return updated.rowCount === 1;
  } catch (error) {
    if (open) await rollback(client);
    throw error;
  } finally {
    client.release();
  }
}
