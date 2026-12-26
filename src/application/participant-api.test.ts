import test from "node:test";
import assert from "node:assert/strict";
import { createParticipantStatusHandler, createSupabaseAccessTokenVerifier } from "./participant-api.js";

test("rejects missing and invalid bearer sessions before database access", async () => {
  let connections = 0;
  const pool = { connect: async () => { connections++; throw new Error("must not connect"); } };
  const handler = createParticipantStatusHandler(pool, async (token) => token === "valid" ? { id: "00000000-0000-4000-8000-000000000001" } : null);
  assert.equal((await handler(new Request("https://local.test"))).status, 401);
  const invalid = await handler(new Request("https://local.test", { headers: { authorization: "Bearer invalid" } }));
  assert.equal(invalid.status, 401);
  assert.equal(connections, 0);
});

test("Supabase verifier asks Auth to validate the session and validates returned user ID", async () => {
  let called = "";
  const verify = createSupabaseAccessTokenVerifier("https://project.supabase.co/", "anon-key", async (url, init) => {
    called = String(url) + "|" + new Headers(init?.headers).get("authorization");
    return new Response(JSON.stringify({ id: "00000000-0000-4000-8000-000000000001" }), { status: 200 });
  });
  assert.deepEqual(await verify("session"), { id: "00000000-0000-4000-8000-000000000001" });
  assert.equal(called, "https://project.supabase.co/auth/v1/user|Bearer session");
  const bad = createSupabaseAccessTokenVerifier("https://project.supabase.co", "key", async () => new Response("{}", { status: 401 }));
  assert.equal(await bad("invalid"), null);
});

test("response is limited to the participant's queue and hides treasury and market details", async () => {
  const pool = { connect: async () => ({
    query: async <Row = Record<string, unknown>>(sql: string) => {
      const rows: unknown[] = sql.includes("JOIN abc_private.queue_entries")
        ? [{ queue_entry_id: "00000000-0000-4000-8000-000000000010", queue_status: "WAITING", queue_position: 2, queued_ahead_count: 0, waiting_started_at: new Date(Date.now()-60_000), waiting_period_ms: "3600000", throughput_per_hour: "2", quote_net_return_usdg_atomic: null, quote_net_return_bps: null, quote_expires_at: null }]
        : [{ ok: 1 }];
      return { rows: rows as Row[], rowCount: rows.length };
    },
    release: () => {},
  })};
  const handler = createParticipantStatusHandler(pool, async () => ({ id: "00000000-0000-4000-8000-000000000001" }));
  const response = await handler(new Request("https://local.test", { headers: { authorization: "Bearer valid" } }));
  const body = await response.json() as Record<string, any>;
  assert.equal(response.status, 200);
  assert.equal(body.queue.id, "00000000-0000-4000-8000-000000000010");
  assert.equal(body.queue.status, "WAITING");
  assert.equal(body.queue.position, 2);
  assert.equal(body.opportunityAvailable, false);
  assert.equal(body.estimatedProfit, null);
  assert.equal("treasury" in body, false);
  assert.equal(response.headers.get("cache-control"), "private, no-store");
});


test("participant status reports queued delay plus mandatory wait without starting the wait early", async () => {
  const pool = { connect: async () => ({
    query: async <Row = Record<string, unknown>>() => ({
      rows: [{
        queue_entry_id: "00000000-0000-4000-8000-000000000010", queue_status: "QUEUED", queue_position: 3, queued_ahead_count: 2,
        waiting_started_at: null, waiting_period_ms: "3600000", throughput_per_hour: "2",
        quote_net_return_usdg_atomic: null, quote_net_return_bps: null, quote_expires_at: null,
      }] as Row[], rowCount: 1,
    }),
    release: () => {},
  })};
  const handler = createParticipantStatusHandler(pool, async () => ({ id: "00000000-0000-4000-8000-000000000001" }));
  const response = await handler(new Request("https://local.test", { headers: { authorization: "Bearer valid" } }));
  const body = await response.json() as Record<string, any>;
  assert.equal(body.queue.estimatedQueueDelayMs, 5_400_000);
  assert.equal(body.queue.estimatedWaitMs, 9_000_000);
  assert.equal(body.queue.waitingTimeRemainingMs, null);
});

test("participant status exposes only the active quote's estimated net profit", async () => {
  const expiresAt = new Date(Date.now() + 60_000);
  const pool = { connect: async () => ({
    query: async <Row = Record<string, unknown>>(sql: string) => ({
      rows: (sql.includes("JOIN abc_private.queue_entries") ? [{
        queue_entry_id: "00000000-0000-4000-8000-000000000010", queue_status: "QUOTED", queue_position: 1, queued_ahead_count: 0,
        waiting_started_at: new Date(Date.now() - 3_600_000), waiting_period_ms: "3600000",
        throughput_per_hour: "1", quote_net_return_usdg_atomic: "2500000",
        quote_net_return_bps: 250, quote_expires_at: expiresAt,
      }] : [{ ok: 1 }]) as Row[],
      rowCount: 1,
    }),
    release: () => {},
  })};
  const handler = createParticipantStatusHandler(pool, async () => ({ id: "00000000-0000-4000-8000-000000000001" }));
  const response = await handler(new Request("https://local.test", { headers: { authorization: "Bearer valid" } }));
  const body = await response.json() as Record<string, any>;
  assert.equal(body.opportunityAvailable, true);
  assert.deepEqual(body.estimatedProfit, {
    amountUsdGAtomic: "2500000", currency: "USDG", amountUnit: "atomic",
    returnBps: "250", expiresAt: expiresAt.toISOString(), label: "ESTIMATE",
  });
  assert.equal("treasury" in body, false);
});
