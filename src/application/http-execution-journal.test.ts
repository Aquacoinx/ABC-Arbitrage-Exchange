import test from "node:test";
import assert from "node:assert/strict";
import { createHttpExecutionJournal } from "./http-execution-journal.js";
import type { ExecutionRequest } from "./execution-controller.js";

const request: ExecutionRequest = {
  chainId: 4663, to: "0x1111111111111111111111111111111111111111",
  data: "0xa9059cbb" + "0".repeat(128), valueWei: 0n, gasLimit: 100000n,
  maxFeePerGasWei: 1000000000n, maxPriorityFeePerGasWei: 100000000n, nonce: 1n, amountUsdGAtomic: 1000000n,
  expiresAtMs: 1_900_000_000_000, idempotencyKey: "abc-execution-key-0001",
};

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
  assert.equal(await journal.reserve(request.idempotencyKey, "a".repeat(64), request), "RESERVED");
  await journal.markSubmitted(request.idempotencyKey, "0x" + "b".repeat(64));
  await journal.markFailed("abc-execution-key-0002", "wallet rejected");
  assert.equal(calls.length, 3);
  assert.ok(calls.every(call => call.url === "/api/treasury/execution-journal"));
  assert.ok(calls.every(call => (call.init?.headers as Record<string, string>).authorization === "Bearer valid-supabase-session"));
  assert.deepEqual(calls.map(call => call.body.action), ["reserve", "submitted", "failed"]);
  assert.equal((calls[0]!.body.request as Record<string, unknown>).amountUsdGAtomic, "1000000");
});

test("HTTP execution journal fails closed without a wallet session or successful API response", async () => {
  const noSession = createHttpExecutionJournal({ getAccessToken: async () => null, request: async () => new Response("{}") });
  await assert.rejects(noSession.reserve(request.idempotencyKey, "a".repeat(64), request), /current OKX treasury wallet session/);
  const denied = createHttpExecutionJournal({
    getAccessToken: async () => "session",
    request: async () => new Response(JSON.stringify({ error: "ABC_TREASURY_WALLET_REQUIRED" }), { status: 403 }),
  });
  await assert.rejects(denied.reserve(request.idempotencyKey, "a".repeat(64), request), /ABC_TREASURY_WALLET_REQUIRED/);
});
