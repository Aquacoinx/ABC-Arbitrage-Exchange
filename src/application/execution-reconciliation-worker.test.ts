import test from "node:test";
import assert from "node:assert/strict";
import { reconcileSubmittedExecutions } from "./execution-reconciliation-worker.js";
import type { SqlPool, SqlClient, SqlResult } from "./quote-issuer.js";
import type { RpcTransport } from "./pons-v4-readonly-provider.js";

const txHash = "0x" + "a".repeat(64);
const blockHash = "0x" + "b".repeat(64);
const treasury = "0x7d2fdbd9d99287c866f97fa161469ce828f52dfa";
const recipient = "0x1111111111111111111111111111111111111111";
const usdg = "0x5fc5360d0400a0fd4f2af552add042d716f1d168";
const transferTopic = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
const topicAddress = (address: string) => "0x" + address.slice(2).toLowerCase().padStart(64, "0");
const amount = 1_000_000n;
const row = {
  id: "00000000-0000-4000-8000-000000000001",
  idempotency_key: "execution-key-0001",
  transaction_hash: txHash,
  request_payload: {
    chainId: 4663, to: usdg,
    data: "0xa9059cbb" + recipient.slice(2).padStart(64, "0") + amount.toString(16).padStart(64, "0"),
    valueWei: "0", gasLimit: "100000", maxFeePerGasWei: "1000000000", maxPriorityFeePerGasWei: "100000000",
    nonce: "1", amountUsdGAtomic: "1000000",
    expiresAtMs: 1900000000000, idempotencyKey: "execution-key-0001",
  },
};

function fakePool() {
  const inserted: unknown[][] = [];
  const pool: SqlPool = {
    async connect(): Promise<SqlClient> {
      return {
        async query<T>(sql: string, values: readonly unknown[] = []): Promise<SqlResult<T>> {
          if (sql.includes("SELECT j.id")) return { rows: [row as T], rowCount: 1 };
          if (sql.includes("INSERT INTO abc_private.execution_receipt_reconciliations")) {
            inserted.push([...values]);
            return { rows: [], rowCount: 1 };
          }
          throw new Error("Unexpected SQL in reconciliation test: " + sql);
        },
        release() {},
      };
    },
  };
  return { pool, inserted };
}

function fakeRpc(finalizedNumber = "0x20", includeTransfer = true): RpcTransport {
  return async (method, params) => {
    if (method === "eth_chainId") return "0x1237";
    if (method === "eth_getTransactionReceipt") return {
      transactionHash: txHash, transactionIndex: "0x0", blockNumber: "0x10",
      blockHash, status: "0x1", from: treasury, to: usdg,
      gasUsed: "0x5208", effectiveGasPrice: "0x1",
      logs: includeTransfer ? [{
        address: usdg, topics: [transferTopic, topicAddress(treasury), topicAddress(recipient)],
        data: "0x" + amount.toString(16).padStart(64, "0"),
      }] : [],
    };
    if (method === "eth_getTransactionByHash") return {
      hash: txHash, from: treasury, to: usdg,
      input: row.request_payload.data, value: "0x0", nonce: "0x1",
      chainId: "0x1237", gas: "0x186a0", maxFeePerGas: "0x3b9aca00", maxPriorityFeePerGas: "0x5f5e100",
    };
    if (method === "eth_getBlockByNumber") {
      const tag = params[0];
      return tag === "finalized"
        ? { number: finalizedNumber, hash: blockHash, timestamp: "0x65000000" }
        : { number: "0x10", hash: blockHash, timestamp: "0x65000000" };
    }
    throw new Error("Unexpected RPC method " + method);
  };
}

test("receipt worker persists only a successful finalized matching treasury transaction", async () => {
  const { pool, inserted } = fakePool();
  const result = await reconcileSubmittedExecutions(pool, fakeRpc(), 10);
  assert.deepEqual(result, { scanned: 1, finalized: 1, pending: 0, rejected: 0 });
  assert.equal(inserted.length, 1);
  assert.equal((JSON.parse(String(inserted[0]?.[2])) as { status: string }).status, "FINALIZED_SUCCESS");
});

test("receipt worker leaves unfinalized transactions pending without writing evidence", async () => {
  const { pool, inserted } = fakePool();
  const result = await reconcileSubmittedExecutions(pool, fakeRpc("0xf"), 10);
  assert.deepEqual(result, { scanned: 1, finalized: 0, pending: 1, rejected: 0 });
  assert.equal(inserted.length, 0);
});

test("receipt worker rejects a successful transaction without the exact USDG transfer event", async () => {
  const { pool, inserted } = fakePool();
  const result = await reconcileSubmittedExecutions(pool, fakeRpc("0x20", false), 10);
  assert.deepEqual(result, { scanned: 1, finalized: 0, pending: 1, rejected: 0 });
  assert.equal(inserted.length, 0);
});
