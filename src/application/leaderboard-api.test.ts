import test from "node:test";
import assert from "node:assert/strict";
import { createLeaderboardHandler } from "./leaderboard-api.js";

test("leaderboard is public read-only and counts only finalized verified records", async () => {
  const queries: string[] = [];
  let queryInFlight = false;
  let maximumConcurrentQueries = 0;
  const pool = {
    async connect() {
      return {
        async query(sql: string) {
          if (queryInFlight) throw new Error("PostgreSQL client received overlapping queries");
          queryInFlight = true;
          maximumConcurrentQueries = Math.max(maximumConcurrentQueries, 1);
          try {
            queries.push(sql);
            await Promise.resolve();
            return { rows: [{ participant: "ABC Member • A1B2", metric: "123" }], rowCount: 1 };
          } finally {
            queryInFlight = false;
          }
        },
        release() {},
      };
    },
  };
  const handler = createLeaderboardHandler(pool as never);
  const response = await handler(new Request("https://example.invalid/api/leaderboard"));
  assert.equal(response.status, 200);
  const body = await response.json() as {
    eligibility: string;
    categories: Record<string, { rank: number; participant: string; metric: string }[]>;
  };
  assert.equal(body.eligibility, "FINALIZED_SETTLEMENTS_AND_CYCLES_ONLY");
  assert.equal(Object.keys(body.categories).length, 4);
  assert.equal(body.categories.highestCycle[0]?.rank, 1);
  assert.equal(body.categories.highestCycle[0]?.participant, "ABC Member • A1B2");
  assert.equal(queries.length, 4);
  assert.equal(maximumConcurrentQueries, 1);
  assert.ok(queries.every((sql) => sql.includes("s.finalized=true")));
  assert.ok(queries.every((sql) => sql.includes("participant_cycles") || sql.includes("referral_rewards")));
  assert.ok(queries.some((sql) => sql.includes("participant_cycle_id")));
  assert.ok(queries.every((sql) => sql.includes("upper(right(t.wallet_address,4))")));
  assert.ok(queries.every((sql) => !/SELECT\s+t\.wallet_address\s*(,|FROM)/i.test(sql)));
});

test("leaderboard rejects writes", async () => {
  const pool = { async connect() { throw new Error("should not connect"); } };
  const handler = createLeaderboardHandler(pool as never);
  const response = await handler(new Request("https://example.invalid/api/leaderboard", { method: "POST" }));
  assert.equal(response.status, 405);
});
