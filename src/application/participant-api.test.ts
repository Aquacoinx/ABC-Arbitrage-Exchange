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
      const rows: unknown[] = sql.includes("FROM abc_private.settlements") ? [] : sql.includes("JOIN abc_private.queue_entries")
        ? [{ queue_entry_id: "00000000-0000-4000-8000-000000000010", queue_status: "WAITING", queue_position: 2, queued_ahead_count: 0, waiting_started_at: new Date(Date.now()-60_000), waiting_period_ms: "3600000", throughput_per_hour: "2", quote_id: null, quote_purchase_cost_usdg_atomic: null, quote_buyback_amount_usdg_atomic: null, quote_abc_quantity_atomic: null, quote_analysis_evidence: null, quote_net_return_usdg_atomic: null, quote_net_return_bps: null, quote_expires_at: null }]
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
  assert.equal(body.latestSettlement, null);
  assert.equal("treasury" in body, false);
  assert.equal(response.headers.get("cache-control"), "private, no-store");
});


test("first participant status poll starts the oldest queued entry and starts its wait clock", async () => {
  const queueId = "00000000-0000-4000-8000-000000000010";
  const traderId = "00000000-0000-4000-8000-000000000001";
  const startedAt = new Date();
  let updateCalled = false;
  let connections = 0;
  const pool = { connect: async () => {
    connections += 1;
    const connection = connections;
    return {
      query: async <Row = Record<string, unknown>>(sql: string) => {
        let rows: unknown[] = [];
        if (connection === 1 && sql.includes("JOIN abc_private.queue_entries")) {
          rows = [{ queue_entry_id: queueId, queue_status: "QUEUED", queue_position: 1, queued_ahead_count: 0,
            waiting_started_at: null, waiting_period_ms: "3600000", throughput_per_hour: "0", quote_id: null,
            quote_purchase_cost_usdg_atomic: null, quote_buyback_amount_usdg_atomic: null, quote_abc_quantity_atomic: null,
            quote_analysis_evidence: null, quote_net_return_usdg_atomic: null, quote_net_return_bps: null, quote_expires_at: null }];
        } else if (connection === 1 && sql.includes("FROM abc_private.settlements s")) {
          rows = [];
        } else if (connection === 2 && sql.includes("SELECT q.id, q.trader_id")) {
          rows = [{ id: queueId, trader_id: traderId }];
        } else if (connection === 3 && sql.includes("SELECT id FROM abc_private.traders")) {
          rows = [{ id: traderId }];
        } else if (connection === 3 && sql.includes("SELECT id, trader_id, status, waiting_period_ms")) {
          rows = [{ id: queueId, trader_id: traderId, status: "QUEUED", waiting_period_ms: "3600000",
            enqueued_at: new Date(Date.now() - 1_000), waiting_started_at: null }];
        } else if (connection === 3 && sql.includes("UPDATE abc_private.queue_entries")) {
          updateCalled = true;
          rows = [{ id: queueId, trader_id: traderId, status: "WAITING", waiting_period_ms: "3600000",
            enqueued_at: new Date(Date.now() - 1_000), waiting_started_at: startedAt }];
        }
        return { rows: rows as Row[], rowCount: rows.length };
      },
      release: () => {},
    };
  }};
  const handler = createParticipantStatusHandler(pool, async () => ({ id: traderId }));
  const response = await handler(new Request("https://local.test", { headers: { authorization: "Bearer valid" } }));
  const body = await response.json() as Record<string, any>;
  assert.equal(response.status, 200);
  assert.equal(body.queue.id, queueId);
  assert.equal(body.queue.status, "WAITING");
  assert.ok(body.queue.waitingTimeRemainingMs <= 3_600_000 && body.queue.waitingTimeRemainingMs >= 3_599_000);
  assert.equal(updateCalled, true);
});

test("participant status reports queued delay plus mandatory wait without starting the wait early", async () => {
  const pool = { connect: async () => ({
    query: async <Row = Record<string, unknown>>(sql: string) => ({
      rows: sql.includes("FROM abc_private.settlements") ? [] : [{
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


test("returns the latest finalized cycle result after the queue entry is completed", async () => {
  const settledAt = new Date("2026-12-26T15:30:00.000Z");
  const pool = { connect: async () => ({
    query: async <Row = Record<string, unknown>>(sql: string) => {
      if (sql.includes("JOIN abc_private.queue_entries")) return { rows: [] as Row[], rowCount: 0 };
      if (sql.includes("FROM abc_private.traders WHERE auth_user_id")) return { rows: [{ ok: 1 }] as Row[], rowCount: 1 };
      if (sql.includes("FROM abc_private.settlements s")) return {
        rows: [{
          id: "00000000-0000-4000-8000-000000000099",
          transaction_hash: "0x" + "33".repeat(32),
          project_paid_usdg_atomic: "10200000",
          project_received_abc_atomic: "100000000000000000000",
          realized_return_usdg_atomic: "197000",
          realized_return_bps: 197,
          settled_at: settledAt,
        }] as Row[], rowCount: 1,
      };
      return { rows: [] as Row[], rowCount: 0 };
    },
    release: () => {},
  })};
  const handler = createParticipantStatusHandler(pool, async () => ({ id: "00000000-0000-4000-8000-000000000001" }));
  const response = await handler(new Request("https://local.test", { headers: { authorization: "Bearer valid" } }));
  const body = await response.json() as Record<string, any>;
  assert.equal(response.status, 200);
  assert.equal(body.queue.status, "NOT_QUEUED");
  assert.deepEqual(body.latestSettlement, {
    id: "00000000-0000-4000-8000-000000000099",
    payoutTransactionHash: "0x" + "33".repeat(32),
    projectPaidUsdGAtomic: "10200000",
    projectReceivedAbcAtomic: "100000000000000000000",
    realizedReturnUsdGAtomic: "197000",
    realizedReturnBps: "197",
    settledAt: settledAt.toISOString(),
  });
});

test("participant status exposes only the active quote's estimated net profit", async () => {
  const expiresAt = new Date(Date.now() + 60_000);
  const pool = { connect: async () => ({
    query: async <Row = Record<string, unknown>>(sql: string) => ({
      rows: (sql.includes("FROM abc_private.settlements") ? [] : sql.includes("JOIN abc_private.queue_entries") ? [{
        queue_entry_id: "00000000-0000-4000-8000-000000000010", queue_status: "QUOTED", queue_position: 1, queued_ahead_count: 0,
        waiting_started_at: new Date(Date.now() - 3_600_000), waiting_period_ms: "3600000",
        throughput_per_hour: "1", quote_id: "00000000-0000-4000-8000-000000000011", quote_status: "ISSUED", settlement_intent_status: null,
        quote_purchase_cost_usdg_atomic: "10000000", quote_buyback_amount_usdg_atomic: "10220000",
        quote_abc_quantity_atomic: "2793240437369270292532564",
        quote_analysis_evidence: { marketSellValueUsdGAtomic: "9351282", minimumMarketSellValueUsdGAtomic: "9258053", targetReturnBps: "200", executionCostsUsdGAtomic: "20812" },
        quote_net_return_usdg_atomic: "200000", quote_net_return_bps: 200, quote_expires_at: expiresAt,
      }] : [{ ok: 1 }]) as Row[],
      rowCount: 1,
    }),
    release: () => {},
  })};
  const handler = createParticipantStatusHandler(pool, async () => ({ id: "00000000-0000-4000-8000-000000000001" }));
  const response = await handler(new Request("https://local.test", { headers: { authorization: "Bearer valid" } }));
  const body = await response.json() as Record<string, any>;
  assert.equal(body.opportunityAvailable, true);
  assert.equal(body.latestSettlement, null);
  assert.deepEqual(body.activeQuote, {
    id: "00000000-0000-4000-8000-000000000011",
    status: "ISSUED",
    settlementIntentStatus: null,
    purchaseCostUsdGAtomic: "10000000",
    buybackAmountUsdGAtomic: "10220000",
    abcQuantityAtomic: "2793240437369270292532564",
    marketSellValueUsdGAtomic: "9351282",
    minimumMarketSellValueUsdGAtomic: "9258053",
    targetReturnBps: "200",
    executionCostsUsdGAtomic: "20812",
    netReturnUsdGAtomic: "200000",
    netReturnBps: "200",
    expiresAt: expiresAt.toISOString(),
  });
  assert.deepEqual(body.estimatedProfit, {
    amountUsdGAtomic: "200000", currency: "USDG", amountUnit: "atomic",
    returnBps: "200", expiresAt: expiresAt.toISOString(), label: "ESTIMATE",
  });
  assert.equal("treasury" in body, false);
});
