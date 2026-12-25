import test from "node:test";
import assert from "node:assert/strict";
import { Pool } from "pg";
import {
  createParticipantRegistrationHandler,
  type VerifiedParticipantIdentity,
} from "./participant-registration-api.js";
import { createParticipantStatusHandler } from "./participant-api.js";

const pool = new Pool({
  host: process.env.PGHOST ?? "localhost",
  port: Number(process.env.PGPORT ?? 5432),
  user: process.env.PGUSER ?? "abc_test",
  password: process.env.PGPASSWORD ?? "abc_test",
  database: process.env.PGDATABASE ?? "abc_test",
  max: 4,
});

test("participant registration enrolls once and status reads the authenticated account's queue", async () => {
  const userId = "00000000-0000-4000-8000-0000000000c3";
  const wallet = "0x00000000000000000000000000000000000000c3";
  const cleanup = async () => {
    await pool.query(
      "DELETE FROM abc_private.queue_entries WHERE trader_id IN (SELECT id FROM abc_private.traders WHERE auth_user_id=$1)",
      [userId],
    );
    await pool.query("DELETE FROM abc_private.traders WHERE auth_user_id=$1", [userId]);
  };
  const identity: VerifiedParticipantIdentity = { id: userId, walletAddress: wallet };
  try {
    await cleanup();
    const register = createParticipantRegistrationHandler(pool, async (token) => token === "verified-test-session" ? identity : null);
    const makeRequest = (key: string) => new Request("https://local.test/api/participant/register", {
      method: "POST",
      headers: { authorization: "Bearer verified-test-session", "content-type": "application/json", "idempotency-key": key },
      body: JSON.stringify({ waitingPeriodMs: 3_600_000 }),
    });

    const first = await register(makeRequest("registration-e2e"));
    const firstBody = await first.json() as { registered: boolean; queue: { id: string; status: string; waitingPeriodMs: number } };
    assert.equal(first.status, 200);
    assert.equal(firstBody.registered, true);
    assert.equal(firstBody.queue.status, "QUEUED");
    assert.equal(firstBody.queue.waitingPeriodMs, 3_600_000);

    const retry = await register(makeRequest("registration-e2e"));
    const retryBody = await retry.json() as { queue: { id: string } };
    assert.equal(retry.status, 200);
    assert.equal(retryBody.queue.id, firstBody.queue.id);

    const rows = await pool.query<{ trader_count: string; queue_count: string }>(
      `SELECT
        (SELECT count(*) FROM abc_private.traders WHERE auth_user_id=$1)::text AS trader_count,
        (SELECT count(*) FROM abc_private.queue_entries q JOIN abc_private.traders t ON t.id=q.trader_id WHERE t.auth_user_id=$1 AND q.status IN ('QUEUED','WAITING','ANALYSIS','QUOTED'))::text AS queue_count`,
      [userId],
    );
    assert.deepEqual(rows.rows[0], { trader_count: "1", queue_count: "1" });

    const status = createParticipantStatusHandler(pool, async (token) => token === "verified-test-session" ? { id: userId } : null);
    const statusResponse = await status(new Request("https://local.test/api/participant/status", {
      headers: { authorization: "Bearer verified-test-session" },
    }));
    const statusBody = await statusResponse.json() as { queue: { status: string; position: number } };
    assert.equal(statusResponse.status, 200);
    assert.equal(statusBody.queue.status, "QUEUED");
    assert.equal(statusBody.queue.position, 1);

    const invalid = await register(new Request("https://local.test/api/participant/register", {
      method: "POST", headers: { authorization: "Bearer invalid", "content-type": "application/json", "idempotency-key": "bad" },
      body: JSON.stringify({ waitingPeriodMs: 3_600_000 }),
    }));
    assert.equal(invalid.status, 401);
  } finally {
    await cleanup();
  }
});

test("participant registration rejects a wallet already linked to another account", async () => {
  const userA = "00000000-0000-4000-8000-0000000000d4";
  const userB = "00000000-0000-4000-8000-0000000000e5";
  const wallet = "0x00000000000000000000000000000000000000d4";
  try {
    await pool.query("DELETE FROM abc_private.traders WHERE auth_user_id=ANY($1::uuid[])", [[userA, userB]]);
    await pool.query(
      "INSERT INTO abc_private.traders(wallet_address,auth_user_id) VALUES($1,$2)",
      [wallet, userA],
    );
    const register = createParticipantRegistrationHandler(pool, async (token) =>
      token === "account-b" ? { id: userB, walletAddress: wallet } : null);
    const response = await register(new Request("https://local.test/api/participant/register", {
      method: "POST",
      headers: { authorization: "Bearer account-b", "content-type": "application/json", "idempotency-key": "wallet-conflict" },
      body: JSON.stringify({ waitingPeriodMs: 3_600_000 }),
    }));
    const body = await response.json() as { error: string };
    assert.equal(response.status, 409);
    assert.equal(body.error, "WALLET_ALREADY_LINKED_TO_ANOTHER_ACCOUNT");
  } finally {
    await pool.query(
      "DELETE FROM abc_private.queue_entries WHERE trader_id IN (SELECT id FROM abc_private.traders WHERE auth_user_id=ANY($1::uuid[]))",
      [[userA, userB]],
    );
    await pool.query("DELETE FROM abc_private.traders WHERE auth_user_id=ANY($1::uuid[])", [[userA, userB]]);
    await pool.end();
  }
});

test.after(async () => {
  await pool.end();
});
