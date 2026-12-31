import test from "node:test";
import assert from "node:assert/strict";
import { keccak256, toHex } from "viem";
import { encodeVaultPayoutCall } from "./treasury-vault-call.js";
import { createPostgresExecutionJournal } from "./postgres-execution-journal.js";
import type { SqlPool, SqlClient, SqlResult } from "./quote-issuer.js";
import type { ExecutionRequest } from "./execution-controller.js";

function fakePool(existing?: { request_hash: string; status: string }, stalePayoutKey?: string) {
  const rows = new Map<string, { request_hash: string; status: string }>();
  if (existing) rows.set("execution-key-0001", existing);
  if (stalePayoutKey) rows.set(stalePayoutKey, { request_hash: "d".repeat(64), status: "RESERVED" });
  const pool: SqlPool = {
    async connect(): Promise<SqlClient> {
      return {
        async query<Row>(sql: string, values: readonly unknown[] = []): Promise<SqlResult<Row>> {
          if (sql === "BEGIN" || sql === "COMMIT" || sql === "ROLLBACK" ||
              sql.includes("pg_advisory_xact_lock")) return { rows: [], rowCount: 0 };
          if (sql.includes("FROM abc_private.participant_cycles")) return { rows: [{ wallet_address:"0x1111111111111111111111111111111111111111",status:"PAYOUT_QUEUED",total_payout_usdg_atomic:"1000000",reserved_usdg_atomic:"1100000",return_tx_hash:"0x"+"e".repeat(64),return_block_number:"15",abc_returned_atomic:"2000000000000000000" } as Row], rowCount:1 };
          if (sql.includes("Abandoned pre-broadcast reservation expired")) {
            const stale = stalePayoutKey ? rows.get(stalePayoutKey) : undefined;
            if (stale?.status === "RESERVED") {
              stale.status = "FAILED";
              return { rows: [], rowCount: 1 };
            }
            return { rows: [], rowCount: 0 };
          }
          if (sql.includes("idempotency_key LIKE $2")) {
            const quoteKey = String(values[0]);
            const currentKey = String(values[2]);
            const active = [...rows.entries()].find(([entryKey, row]) =>
              (entryKey === quoteKey || entryKey.startsWith(quoteKey + ":")) &&
              entryKey !== currentKey && (row.status === "RESERVED" || row.status === "SUBMITTED"));
            return { rows: active ? [{ idempotency_key: active[0] } as Row] : [], rowCount: active ? 1 : 0 };
          }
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
  maxFeePerGasWei: 1000000000n, maxPriorityFeePerGasWei: 100000000n, nonce: 1n, amountUsdGAtomic: 1000000n,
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

test("Postgres journal allows only one active payout attempt per quote and permits retry after explicit rejection", async () => {
  const { pool } = fakePool();
  const journal = createPostgresExecutionJournal(pool);
  const quoteId = "00000000-0000-4000-8000-000000000301";
  const firstKey = "abc-payout:" + quoteId + ":00000000-0000-4000-8000-000000000302";
  const secondKey = "abc-payout:" + quoteId + ":00000000-0000-4000-8000-000000000303";
  const vault = "0x3333333333333333333333333333333333333333";
  process.env.ABC_PAYOUT_VAULT_ADDRESS = vault;
  const payoutId = keccak256(toHex("ABC:participant-cycle-payout:" + quoteId));
  const payoutRequest = (idempotencyKey: string): ExecutionRequest => ({
    ...request, to:vault,
    data:encodeVaultPayoutCall({
      recipient:"0x1111111111111111111111111111111111111111",
      amountUsdGAtomic:1_000_000n,payoutId,nonce:BigInt(payoutId),
      expiry:BigInt(Math.floor(Date.now()/1000)+300),
      policySignature:("0x"+"1".repeat(130)) as never,
    }),
    expiresAtMs:Date.now()+240_000,idempotencyKey,
  });
  const firstRequest = payoutRequest(firstKey);
  const secondRequest = payoutRequest(secondKey);
  assert.equal(await journal.reserve(firstKey, hash, firstRequest), "RESERVED");
  assert.equal(await journal.reserve(secondKey, hash, secondRequest), "CONFLICT");
  await journal.markFailed(firstKey, "Explicit wallet rejection (4001)");
  assert.equal(await journal.reserve(secondKey, hash, secondRequest), "RESERVED");
});

test("Postgres journal blocks a second payout attempt after the first has been submitted", async () => {
  const { pool } = fakePool();
  const journal = createPostgresExecutionJournal(pool);
  const quoteId = "00000000-0000-4000-8000-000000000401";
  const firstKey = "abc-payout:" + quoteId + ":00000000-0000-4000-8000-000000000402";
  const secondKey = "abc-payout:" + quoteId + ":00000000-0000-4000-8000-000000000403";
  const vault = "0x3333333333333333333333333333333333333333";
  process.env.ABC_PAYOUT_VAULT_ADDRESS = vault;
  const payoutId = keccak256(toHex("ABC:participant-cycle-payout:" + quoteId));
  const payoutRequest = (idempotencyKey: string): ExecutionRequest => ({
    ...request, to:vault,
    data:encodeVaultPayoutCall({
      recipient:"0x1111111111111111111111111111111111111111",
      amountUsdGAtomic:1_000_000n,payoutId,nonce:BigInt(payoutId),
      expiry:BigInt(Math.floor(Date.now()/1000)+300),
      policySignature:("0x"+"1".repeat(130)) as never,
    }),
    expiresAtMs:Date.now()+240_000,idempotencyKey,
  });
  assert.equal(await journal.reserve(firstKey, hash, payoutRequest(firstKey)), "RESERVED");
  await journal.markSubmitted(firstKey, tx);
  assert.equal(await journal.reserve(secondKey, hash, payoutRequest(secondKey)), "CONFLICT");
});

test("journal releases an abandoned pre-broadcast reservation so the payout can retry", async () => {
  const quoteId = "00000000-0000-4000-8000-000000000501";
  const staleKey = "abc-payout:" + quoteId + ":00000000-0000-4000-8000-000000000502";
  const retryKey = "abc-payout:" + quoteId + ":00000000-0000-4000-8000-000000000503";
  const vault = "0x3333333333333333333333333333333333333333";
  process.env.ABC_PAYOUT_VAULT_ADDRESS = vault;
  const payoutId = keccak256(toHex("ABC:participant-cycle-payout:" + quoteId));
  const payoutRequest = (idempotencyKey: string): ExecutionRequest => ({
    ...request, to: vault,
    data: encodeVaultPayoutCall({
      recipient: "0x1111111111111111111111111111111111111111",
      amountUsdGAtomic: 1_000_000n, payoutId, nonce: BigInt(payoutId),
      expiry: BigInt(Math.floor(Date.now() / 1000) + 300),
      policySignature: ("0x" + "1".repeat(130)) as never,
    }),
    expiresAtMs: Date.now() + 240_000, idempotencyKey,
  });
  const { pool, rows } = fakePool(undefined, staleKey);
  const journal = createPostgresExecutionJournal(pool);
  assert.equal(await journal.reserve(retryKey, hash, payoutRequest(retryKey)), "RESERVED");
  assert.equal(rows.get(staleKey)?.status, "FAILED");
});
