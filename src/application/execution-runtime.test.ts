import test from "node:test";
import assert from "node:assert/strict";
import { createPostgresControlledExecutor } from "./execution-runtime.js";
import type { SqlPool, SqlClient, SqlResult } from "./quote-issuer.js";
import type { ExecutionPolicy } from "./execution-controller.js";

const request = {
  chainId: 4663, to: "0x1111111111111111111111111111111111111111",
  data: "0x12345678aabb", valueWei: 0n, gasLimit: 300_000n,
  maxFeePerGasWei: 1_000_000_000n, maxPriorityFeePerGasWei: 100_000_000n, nonce: 0n, amountUsdGAtomic: 1_000_000n,
  expiresAtMs: 2_000_000, idempotencyKey: "abc-execution-runtime-0001",
};
const policy: ExecutionPolicy = {
  environment: "production", chainId: 4663, executionEnabled: false,
  signingEnabled: false, broadcastingEnabled: false, quoteIssuanceEnabled: false,
  emergencyPaused: false, maxGasLimit: 500_000n, maxFeePerGasWei: 2_000_000_000n, maxPriorityFeePerGasWei: 500_000_000n,
  maxUsdGPerTransactionAtomic: 10_000_000n,
  allowedTargets: [request.to], allowedFunctionSelectors: ["0x12345678"],
};

test("Postgres composition connects durable journal and still fails closed before signing", async () => {
  let sqlWrites = 0, signCalls = 0, broadcastCalls = 0;
  const pool: SqlPool = {
    async connect(): Promise<SqlClient> {
      return {
        async query<Row>(sql: string): Promise<SqlResult<Row>> {
          if (sql.includes("INSERT INTO abc_private.execution_journal")) sqlWrites++;
          return { rows: [], rowCount: 0 };
        },
        release() {},
      };
    },
  };
  const executor = createPostgresControlledExecutor({
    pool, getPolicy: async () => policy,
    signer: { signTransaction: async () => { signCalls++; return "0x" + "12".repeat(100); } },
    broadcaster: { broadcastRawTransaction: async () => { broadcastCalls++; return "0x" + "a".repeat(64); } },
    now: () => 1_000_000,
  });
  await assert.rejects(executor.execute(request), /must all be explicitly enabled/);
  assert.equal(sqlWrites, 0);
  assert.equal(signCalls, 0);
  assert.equal(broadcastCalls, 0);
});
