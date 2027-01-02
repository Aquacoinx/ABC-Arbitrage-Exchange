import test from "node:test";
import assert from "node:assert/strict";
import { Pool } from "pg";
import { createParticipantStatusHandler } from "./participant-api.js";

const pool = new Pool({
  host: process.env.PGHOST ?? "localhost",
  port: Number(process.env.PGPORT ?? 5432),
  user: process.env.PGUSER ?? "abc_test",
  password: process.env.PGPASSWORD ?? "abc_test",
  database: process.env.PGDATABASE ?? "abc_test",
  max: 4,
});

test("participant status is isolated to the authenticated Supabase account", async () => {
  const userA = "00000000-0000-4000-8000-0000000000a1";
  const userB = "00000000-0000-4000-8000-0000000000b2";
  const walletA = "0x00000000000000000000000000000000000000a1";
  const walletB = "0x00000000000000000000000000000000000000b2";
  const cleanup = async () => {
    // Queue rows reference traders; remove test-owned children before parents.
    await pool.query(
      `DELETE FROM abc_private.queue_entries
       WHERE trader_id IN (SELECT id FROM abc_private.traders WHERE auth_user_id = ANY($1::uuid[]))`,
      [[userA, userB]],
    );
    await pool.query(
      `DELETE FROM abc_private.traders WHERE auth_user_id = ANY($1::uuid[])`,
      [[userA, userB]],
    );
  };
  try {
    await cleanup();
    const a = await pool.query<{ id: string }>(
      `INSERT INTO abc_private.traders(wallet_address, auth_user_id)
       VALUES ($1, $2) RETURNING id`, [walletA, userA],
    );
    const b = await pool.query<{ id: string }>(
      `INSERT INTO abc_private.traders(wallet_address, auth_user_id)
       VALUES ($1, $2) RETURNING id`, [walletB, userB],
    );
    const queueA = await pool.query<{ id: string }>(
      `INSERT INTO abc_private.queue_entries(trader_id, status, waiting_period_ms, idempotency_key, enqueued_at)
       VALUES ($1, 'QUEUED', 3600000, $2, clock_timestamp()-interval '1 second') RETURNING id`, [a.rows[0]!.id, "participant-isolation-a"],
    );
    const queueB = await pool.query<{ id: string }>(
      `INSERT INTO abc_private.queue_entries(trader_id, status, waiting_period_ms, idempotency_key)
       VALUES ($1, 'QUEUED', 7200000, $2) RETURNING id`, [b.rows[0]!.id, "participant-isolation-b"],
    );

    const handler = createParticipantStatusHandler(pool, async (token) => {
      if (token === "account-a") return { id: userA };
      if (token === "account-b") return { id: userB };
      return null;
    });

    const responseA = await handler(new Request(
      "https://local.test/api/participant/status?traderId=" + b.rows[0]!.id + "&wallet=" + walletB,
      { headers: { authorization: "Bearer account-a" } },
    ));
    const responseB = await handler(new Request(
      "https://local.test/api/participant/status?traderId=" + a.rows[0]!.id + "&wallet=" + walletA,
      { headers: { authorization: "Bearer account-b" } },
    ));
    const bodyA = await responseA.json() as { queue: { status: string; position: number; estimatedWaitMs: number | null; waitingTimeRemainingMs: number | null } };
    const bodyB = await responseB.json() as { queue: { status: string; position: number; estimatedWaitMs: number | null; estimatedQueueDelayMs: number | null; waitingTimeRemainingMs: number | null } };

    assert.equal(responseA.status, 200);
    assert.equal(responseB.status, 200);
    assert.equal(bodyA.queue.status, "WAITING");
    assert.equal(bodyB.queue.status, "QUEUED");
    assert.equal(bodyA.queue.position, 1);
    assert.equal(bodyB.queue.position, 2);
    assert.ok(bodyA.queue.waitingTimeRemainingMs !== null &&
      bodyA.queue.waitingTimeRemainingMs > 0 &&
      bodyA.queue.waitingTimeRemainingMs <= 3_600_000);
    assert.equal(bodyB.queue.waitingTimeRemainingMs, null);
    assert.equal(bodyA.queue.estimatedWaitMs, bodyA.queue.waitingTimeRemainingMs);
    // A queued participant has no mandatory wait countdown until their turn
    // starts. Queue-delay estimates may legitimately exist when the system
    // has completed-cycle throughput history from earlier integration tests.
    if (bodyB.queue.estimatedQueueDelayMs === null) {
      assert.equal(bodyB.queue.estimatedWaitMs, null);
    } else {
      assert.ok(bodyB.queue.estimatedQueueDelayMs >= 0);
      assert.equal(bodyB.queue.estimatedWaitMs, bodyB.queue.estimatedQueueDelayMs + 7_200_000);
    }
    assert.equal(queueA.rows.length, 1);
    assert.equal(queueB.rows.length, 1);
  } finally {
    await cleanup();
    await pool.end();
  }
});
