import test from "node:test";
import assert from "node:assert/strict";
import { createHttpExecutionJournal } from "./http-execution-journal.js";

test("HTTP execution journal uses the authenticated treasury API for all journal transitions", async () => {
  const calls: Array<{ url: string; init?: RequestInit; body: Record<string, unknown> }> = [];
  const journal = createHttpExecutionJournal({
    getAccessToken: async () => "valid-supabase-session",
    request: async (url, init) => {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      calls.push({ url, init, body });
      const status = body.action === "reserve" ? "RESERVED" : body.action === "submitted" ? "SUBMITTED" : "FAILED";
      return new Response(JSON.stringify({ status }), { status: 200, headers: { "content-type": "application/json" } });
    },
  });
  assert.equal(await journal.reserve("abc-execution-key-0001", "a".repeat(64)), "RESERVED");
  await journal.markSubmitted("abc-execution-key-0001", "0x" + "b".repeat(64));
  await journal.markFailed("abc-execution-key-0002", "wallet rejected");
  assert.equal(calls.length, 3);
  assert.ok(calls.every(call => call.url === "/api/treasury/execution-journal"));
  assert.ok(calls.every(call => (call.init?.headers as Record<string, string>).authorization === "Bearer valid-supabase-session"));
  assert.deepEqual(calls.map(call => call.body.action), ["reserve", "submitted", "failed"]);
});

test("HTTP execution journal fails closed without a wallet session or successful API response", async () => {
  const noSession = createHttpExecutionJournal({ getAccessToken: async () => null, request: async () => new Response("{}") });
  await assert.rejects(noSession.reserve("abc-execution-key-0001", "a".repeat(64)), /current OKX treasury wallet session/);
  const denied = createHttpExecutionJournal({
    getAccessToken: async () => "session",
    request: async () => new Response(JSON.stringify({ error: "ABC_TREASURY_WALLET_REQUIRED" }), { status: 403 }),
  });
  await assert.rejects(denied.reserve("abc-execution-key-0001", "a".repeat(64)), /ABC_TREASURY_WALLET_REQUIRED/);
});