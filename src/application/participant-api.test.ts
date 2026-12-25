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
        ? [{ queue_status: "WAITING", queue_position: 2, waiting_started_at: new Date(Date.now()-60_000), waiting_period_ms: "3600000", throughput_per_hour: "2" }]
        : [{ ok: 1 }];
      return { rows: rows as Row[], rowCount: rows.length };
    },
    release: () => {},
  })};
  const handler = createParticipantStatusHandler(pool, async () => ({ id: "00000000-0000-4000-8000-000000000001" }));
  const response = await handler(new Request("https://local.test", { headers: { authorization: "Bearer valid" } }));
  const body = await response.json() as Record<string, any>;
  assert.equal(response.status, 200);
  assert.equal(body.queue.status, "WAITING");
  assert.equal(body.queue.position, 2);
  assert.equal(body.opportunityAvailable, false);
  assert.equal(body.estimatedProfit, null);
  assert.equal("treasury" in body, false);
  assert.equal(response.headers.get("cache-control"), "private, no-store");
});
