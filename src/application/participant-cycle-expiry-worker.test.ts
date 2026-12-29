import test from "node:test";
import assert from "node:assert/strict";
import { releaseExpiredParticipantCycleQuotes } from "./participant-cycle-api.js";
import type { SqlClient, SqlPool } from "./quote-issuer.js";

function fakePool(rows: Array<{ id: string; reserved_usdg_atomic: string }>, failTreasury = false) {
  const queries: string[] = [];
  const values: unknown[][] = [];
  const pool: SqlPool = {
    connect: async () => {
      const client: SqlClient = {
        query: async <Row = Record<string, unknown>>(sql: string, params: readonly unknown[] = []) => {
          queries.push(sql); values.push([...params]);
          if (sql.includes("SELECT singleton FROM abc_private.treasury_state")) {
            return { rows: [{ singleton: true }] as Row[], rowCount: 1 };
          }
          if (sql.includes("WITH expired AS")) return { rows: rows as Row[], rowCount: rows.length };
          if (sql.includes("UPDATE abc_private.treasury_state")) {
            return { rows: failTreasury ? [] as Row[] : [{ singleton: true }] as Row[], rowCount: failTreasury ? 0 : 1 };
          }
          return { rows: [] as Row[], rowCount: 1 };
        },
        release: () => {},
      };
      return client;
    },
  };
  return { pool, queries, values };
}

test("expired pre-return cycle quotes release their full reserve with ledger entries", async () => {
  const { pool, queries, values } = fakePool([
    { id: "00000000-0000-4000-8000-000000000001", reserved_usdg_atomic: "51000000" },
    { id: "00000000-0000-4000-8000-000000000002", reserved_usdg_atomic: "102000000" },
  ]);
  const now = new Date("2026-12-29T12:00:00.000Z");
  const result = await releaseExpiredParticipantCycleQuotes(pool, 50, now);
  assert.equal(result.releasedCycles, 2);
  assert.equal(result.releasedUsdGAtomic, 153_000_000n);
  assert.ok(queries.some((sql) => sql.includes("FOR UPDATE SKIP LOCKED")));
  assert.ok(queries.some((sql) => sql.includes("RESERVATION_RELEASE")));
  assert.equal(values.find((entry) => entry.length === 2)?.[0], now);
});

test("expiry worker fails closed if Treasury committed reserve cannot be released", async () => {
  const { pool } = fakePool([
    { id: "00000000-0000-4000-8000-000000000001", reserved_usdg_atomic: "51000000" },
  ], true);
  await assert.rejects(
    releaseExpiredParticipantCycleQuotes(pool, 50, new Date()),
    /EXPIRED_CYCLE_RESERVE_RELEASE_FAILED/,
  );
});
