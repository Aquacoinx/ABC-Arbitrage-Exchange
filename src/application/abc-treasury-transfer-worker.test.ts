import test from "node:test";
import assert from "node:assert/strict";
import { processDueAbcTreasuryTransfers } from "./abc-treasury-transfer-worker.js";
import { ABC_PONS_V4_MARKET as market } from "./abc-pons-v4-market.js";
import type { SqlPool } from "./quote-issuer.js";

function poolWithRows(rows: unknown[] = []): SqlPool {
  return {
    async connect() {
      return {
        async query<Row = Record<string, unknown>>(sql: string) {
          if (sql.includes("execution_journal")) return { rows: rows as Row[], rowCount: rows.length };
          if (/^(BEGIN|COMMIT|ROLLBACK)/.test(sql.trim())) return { rows: [] as Row[], rowCount: 0 };
          if (sql.includes("WITH due AS")) return { rows: [] as Row[], rowCount: 0 };
          throw new Error("Unexpected SQL in isolated worker test: " + sql.slice(0,80));
        },
        release() {},
      };
    },
  };
}

test("ABC transfer worker remains reconciliation-only when execution is disabled", async () => {
  const calls: string[] = [];
  const result = await processDueAbcTreasuryTransfers({
    pool: poolWithRows(),
    rpc: async (method: string) => {
      calls.push(method);
      if (method === "eth_chainId") return "0x1237";
      if (method === "eth_getCode") return "0x6000";
      throw new Error("Unexpected RPC method " + method);
    },
    sourceWallet: market.marketBuybackWallet,
    enabled: false,
  });
  assert.equal(result.status, "DISABLED");
  assert.equal(result.submitted, 0);
  assert.equal(result.finalized, 0);
  assert.deepEqual(calls, ["eth_chainId", "eth_getCode"]);
});

test("ABC transfer worker rejects central Treasury as the participant return source", async () => {
  await assert.rejects(() => processDueAbcTreasuryTransfers({
    pool: poolWithRows(),
    rpc: async () => "0x1237",
    sourceWallet: "0x0000000000000000000000000000000000000001",
    enabled: false,
  }), /dedicated ABC return wallet/);
});

test("ABC transfer worker rejects a non-Robinhood chain before reading or sending", async () => {
  await assert.rejects(() => processDueAbcTreasuryTransfers({
    pool: poolWithRows(),
    rpc: async () => "0x1",
    sourceWallet: market.marketBuybackWallet,
    enabled: false,
  }), /Robinhood Chain 4663/);
});
