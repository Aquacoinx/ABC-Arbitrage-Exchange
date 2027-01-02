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

test("ABC transfer worker refuses to sign or broadcast when the return wallet cannot cover maximum gas", async () => {
  const calls: string[] = [];
  const cycleId = "123e4567-e89b-42d3-a456-426614174001";
  let journaled = false;
  let signed = false;
  const pool = {
    async connect() {
      return {
        async query<Row = Record<string, unknown>>(sql: string) {
          if (sql.includes("SELECT j.id,j.idempotency_key")) return { rows: [] as Row[], rowCount: 0 };
          if (sql.includes("SELECT s.cycle_id::text")) return { rows: [{
            cycle_id: cycleId, wallet_address: "0x00000000000000000000000000000000000000a2",
            status: "RETURN_QUEUED", deposit_amount_abc_atomic: "100", return_amount_abc_atomic: "120",
            reservation_amount: "120", reservation_status: "ACTIVE",
          }] as Row[], rowCount: 1 };
          if (sql.includes("SELECT status FROM abc_private.participant_abc_cycle_state")) return {
            rows: [{ status: "RETURN_QUEUED" }] as Row[], rowCount: 1,
          };
          if (sql.includes("INSERT INTO abc_private.execution_journal")) { journaled = true; return { rows: [] as Row[], rowCount: 1 }; }
          if (/^(BEGIN|COMMIT|ROLLBACK)/.test(sql.trim()) || sql.includes("pg_advisory_lock") ||
              sql.includes("pg_advisory_unlock")) return { rows: [] as Row[], rowCount: 0 };
          throw new Error("Unexpected SQL in low-gas worker test: " + sql.slice(0, 100));
        },
        release() {},
      };
    },
  } as unknown as SqlPool;
  const result = await processDueAbcTreasuryTransfers({
    pool,
    rpc: async (method: string) => {
      calls.push(method);
      if (method === "eth_chainId") return "0x1237";
      if (method === "eth_getCode") return "0x6000";
      if (method === "eth_call") return "0x" + (1_000n).toString(16).padStart(64, "0");
      if (method === "eth_getTransactionCount") return "0x0";
      if (method === "eth_estimateGas") return "0x5208";
      if (method === "eth_maxPriorityFeePerGas") return "0x3b9aca00";
      if (method === "eth_getBlockByNumber") return { baseFeePerGas: "0x3b9aca00" };
      if (method === "eth_getBalance") return "0x0";
      throw new Error("Unexpected RPC method " + method);
    },
    sourceWallet: market.marketBuybackWallet,
    signer: { signTransaction: async () => { signed = true; return "0x1234"; } } as never,
    enabled: true,
    maxGasLimit: 100_000n,
    maxFeePerGasWei: 10_000_000_000n,
    maxPriorityFeePerGasWei: 2_000_000_000n,
  });
  assert.equal(result.failed, 1);
  assert.equal(result.submitted, 0);
  assert.equal(signed, false);
  assert.equal(journaled, false);
  assert.equal(calls.includes("eth_getBalance"), true);
  assert.equal(calls.includes("eth_sendRawTransaction"), false);
});

test("ABC transfer worker rejects central Treasury as the participant return source", async () => {
  await assert.rejects(() => processDueAbcTreasuryTransfers({
    pool: poolWithRows(),
    rpc: async () => "0x1237",
    sourceWallet: "0x0000000000000000000000000000000000000001",
    enabled: false,
  }), /approved ABC Treasury wallet/);
});

test("ABC transfer worker rejects a non-Robinhood chain before reading or sending", async () => {
  await assert.rejects(() => processDueAbcTreasuryTransfers({
    pool: poolWithRows(),
    rpc: async () => "0x1",
    sourceWallet: market.marketBuybackWallet,
    enabled: false,
  }), /Robinhood Chain 4663/);
});


test("ABC transfer worker signs, journals and broadcasts the exact reserved return from the approved ABC Treasury wallet", async () => {
  const { keccak256 } = await import("viem");
  const calls: string[] = [];
  const cycleId = "123e4567-e89b-42d3-a456-426614174000";
  const participant = "0x00000000000000000000000000000000000000a1";
  const rawTransaction = "0x1234";
  const expectedHash = keccak256(rawTransaction);
  let journaled = false;
  let statusUpdated = false;
  const pool = {
    async connect() {
      return {
        async query<Row = Record<string, unknown>>(sql: string) {
          if (sql.includes("SELECT j.id,j.idempotency_key")) return { rows: [] as Row[], rowCount: 0 };
          if (sql.includes("SELECT s.cycle_id::text")) return {
            rows: [{
              cycle_id: cycleId, wallet_address: participant, status: "RETURN_QUEUED",
              deposit_amount_abc_atomic: "100", return_amount_abc_atomic: "120",
              reservation_amount: "120", reservation_status: "ACTIVE",
            }] as Row[], rowCount: 1,
          };
          if (sql.includes("SELECT status FROM abc_private.participant_abc_cycle_state")) {
            return { rows: [{ status: "RETURN_QUEUED" }] as Row[], rowCount: 1 };
          }
          if (sql.includes("INSERT INTO abc_private.execution_journal")) {
            journaled = true;
            return { rows: [] as Row[], rowCount: 1 };
          }
          if (sql.includes("UPDATE abc_private.participant_abc_cycle_state")) {
            statusUpdated = true;
            return { rows: [] as Row[], rowCount: 1 };
          }
          if (/^(BEGIN|COMMIT|ROLLBACK)/.test(sql.trim()) || sql.includes("pg_advisory_lock") ||
              sql.includes("pg_advisory_unlock")) return { rows: [] as Row[], rowCount: 0 };
          throw new Error("Unexpected SQL in enabled transfer test: " + sql.slice(0, 100));
        },
        release() {},
      };
    },
  } as unknown as SqlPool;
  const result = await processDueAbcTreasuryTransfers({
    pool,
    rpc: async (method: string) => {
      calls.push(method);
      if (method === "eth_chainId") return "0x1237";
      if (method === "eth_getCode") return "0x6000";
      if (method === "eth_call") return "0x" + (1_000n).toString(16).padStart(64, "0");
      if (method === "eth_getBalance") return "0xde0b6b3a7640000";
      if (method === "eth_getTransactionCount") return "0x0";
      if (method === "eth_estimateGas") return "0x5208";
      if (method === "eth_maxPriorityFeePerGas") return "0x3b9aca00";
      if (method === "eth_getBlockByNumber") return { baseFeePerGas: "0x3b9aca00" };
      if (method === "eth_sendRawTransaction") return expectedHash;
      throw new Error("Unexpected RPC method " + method);
    },
    sourceWallet: market.marketBuybackWallet,
    signer: { signTransaction: async () => rawTransaction } as never,
    enabled: true,
    maxGasLimit: 100_000n,
    maxFeePerGasWei: 10_000_000_000n,
    maxPriorityFeePerGasWei: 2_000_000_000n,
  });
  assert.equal(result.status, "AUTOMATED");
  assert.equal(result.submitted, 1);
  assert.equal(result.failed, 0);
  assert.equal(journaled, true);
  assert.equal(statusUpdated, true);
  assert.equal(calls.includes("eth_sendRawTransaction"), true);
});
