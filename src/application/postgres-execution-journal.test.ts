import test from "node:test";
import assert from "node:assert/strict";
import { createPostgresExecutionJournal } from "./postgres-execution-journal.js";
import type { SqlPool, SqlClient, SqlResult } from "./quote-issuer.js";
import type { ExecutionRequest } from "./execution-controller.js";

function fakePool(existing?: { request_hash: string; status: string }) {
  const rows = new Map<string, { request_hash: string; status: string }>();
  if (existing) rows.set("execution-key-0001", existing);
  const pool: SqlPool = {
    async connect(): Promise<SqlClient> {
      return {
        async query<Row>(sql: string, values: readonly unknown[] = []): Promise<SqlResult<Row>> {
          if (sql === "BEGIN" || sql === "COMMIT" || sql === "ROLLBACK") return { rows: [], rowCount: 0 };
          if (sql.includes("INSERT INTO abc_private.execution_journal")) {
            const key = String(values[0]);
            if (rows.has(key)) return { rows: [], rowCount: 0 };
            rows.set(key, { request_hash: String(values[1]), status: "RESERVED" });
            return { rows: [{ idempotency_key: key } as Row], rowCount: 1 };
          }
          if (sql.includes("SELECT request_hash, status")) {
            const row = rows.get(String(values[0]));
            return { rows: row ? [row as Row] : [], rowCount: row ? 1 : 0 };
          }
          if (sql.includes("SET status = 'SUBMITTED'")) {
            const row = rows.get(String(values[0]));
            if (!row || row.status !== "RESERVED") return { rows: [], rowCount: 0 };
            row.status = "SUBMITTED";
            return { rows: [], rowCount: 1 };
          }
          if (sql.includes("SET status = 'FAILED'")) {
            const row = rows.get(String(values[0]));
            if (!row || row.status !== "RESERVED") return { rows: [], rowCount: 0 };
            row.status = "FAILED";
            return { rows: [], rowCount: 1 };
          }
          throw new Error("Unexpected SQL in journal test: " + sql);
        },
        release() {},
      };
    },
  };
  return { pool, rows };
}
const key = "execution-key-0001";
const hash = "a".repeat(64);
const tx = "0x" + "b".repeat(64);
const request: ExecutionRequest = {
  chainId: 4663, to: "0x1111111111111111111111111111111111111111",
  data: "0xa9059cbb" + "0".repeat(128), valueWei: 0n, gasLimit: 100000n,
  maxFeePerGasWei: 1000000000n, nonce: 1n, amountUsdGAtomic: 1000000n,
  expiresAtMs: 1_900_000_000_000, idempotencyKey: key,
};

test("Postgres journal reserves once and reports submitted replay without signing", async () => {
  const { pool } = fakePool();
  const journal = createPostgresExecutionJournal(pool);
  assert.equal(await journal.reserve(key, hash, request), "RESERVED");
  await journal.markSubmitted(key, tx);
  assert.equal(await journal.reserve(key, hash, request), "ALREADY_SUBMITTED");
});

test("Postgres journal rejects key reuse with different transaction terms", async () => {
  const { pool } = fakePool();
  const journal = createPostgresExecutionJournal(pool);
  assert.equal(await journal.reserve(key, hash, request), "RESERVED");
  assert.equal(await journal.reserve(key, "c".repeat(64), request), "CONFLICT");
});

test("Postgres journal does not automatically retry ambiguous or failed reservations", async () => {
  const { pool } = fakePool();
  const journal = createPostgresExecutionJournal(pool);
  assert.equal(await journal.reserve(key, hash, request), "RESERVED");
  await journal.markFailed(key, "RPC outcome uncertain");
  assert.equal(await journal.reserve(key, hash, request), "CONFLICT");
});

test("Postgres journal validates transaction hashes", async () => {
  const { pool } = fakePool();
  const journal = createPostgresExecutionJournal(pool);
  await assert.rejects(() => journal.markSubmitted(key, "0x1234"), /Invalid transaction hash/);
});
