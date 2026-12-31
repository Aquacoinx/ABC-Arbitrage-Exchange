import test from "node:test";
import assert from "node:assert/strict";
import { keccak256 } from "viem";
import { createControlledExecutor, type ExecutionJournal, type ExecutionPolicy } from "./execution-controller.js";

const request = {
  chainId: 4663,
  to: "0x1111111111111111111111111111111111111111",
  data: "0x12345678aabb",
  valueWei: 0n,
  gasLimit: 300_000n,
  maxFeePerGasWei: 1_000_000_000n,
  maxPriorityFeePerGasWei: 100_000_000n,
  nonce: 0n,
  amountUsdGAtomic: 1_000_000n,
  expiresAtMs: 2_000_000,
  idempotencyKey: "abc-execution-test-0001",
};

function policy(overrides: Partial<ExecutionPolicy> = {}): ExecutionPolicy {
  return {
    environment: "production",
    chainId: 4663,
    executionEnabled: false,
    signingEnabled: false,
    broadcastingEnabled: false,
    quoteIssuanceEnabled: false,
    emergencyPaused: false,
    maxGasLimit: 500_000n,
    maxFeePerGasWei: 2_000_000_000n,
    maxPriorityFeePerGasWei: 500_000_000n,
    maxUsdGPerTransactionAtomic: 10_000_000n,
    allowedTargets: [request.to],
    allowedFunctionSelectors: ["0x12345678"],
    ...overrides,
  };
}

function journal(): ExecutionJournal {
  return {
    reserve: async () => "RESERVED",
    markSubmitted: async () => undefined,
    markFailed: async () => undefined,
  };
}

test("production defaults fail closed before signer or broadcaster can run", async () => {
  let signCalls = 0, broadcastCalls = 0;
  const executor = createControlledExecutor({
    getPolicy: async () => policy(),
    signer: { signTransaction: async () => { signCalls++; return "0x1234"; } },
    broadcaster: { broadcastRawTransaction: async () => { broadcastCalls++; return "0x" + "a".repeat(64); } },
    journal: journal(),
    now: () => 1_000_000,
  });
  await assert.rejects(executor.execute(request), /must all be explicitly enabled/);
  assert.equal(signCalls, 0);
  assert.equal(broadcastCalls, 0);
});

test("emergency pause blocks signing and broadcasting", async () => {
  let signCalls = 0;
  const executor = createControlledExecutor({
    getPolicy: async () => policy({ emergencyPaused: true, executionEnabled: true, signingEnabled: true, broadcastingEnabled: true, quoteIssuanceEnabled: true }),
    signer: { signTransaction: async () => { signCalls++; return "0x1234"; } },
    broadcaster: { broadcastRawTransaction: async () => "0x" + "a".repeat(64) },
    journal: journal(),
    now: () => 1_000_000,
  });
  await assert.rejects(executor.execute(request), /emergency pause/);
  assert.equal(signCalls, 0);
});

test("wrong chain, target, selector, native value and exposure are rejected", async () => {
  const enabled = policy({ executionEnabled: true, signingEnabled: true, broadcastingEnabled: true, quoteIssuanceEnabled: true });
  const executor = createControlledExecutor({
    getPolicy: async () => enabled,
    signer: { signTransaction: async () => "0x123456" },
    broadcaster: { broadcastRawTransaction: async () => "0x" + "a".repeat(64) },
    journal: journal(),
    now: () => 1_000_000,
  });
  await assert.rejects(executor.execute({ ...request, chainId: 1 }), /Robinhood Chain 4663/);
  await assert.rejects(executor.execute({ ...request, to: "0x2222222222222222222222222222222222222222" }), /not allowlisted/);
  await assert.rejects(executor.execute({ ...request, data: "0xdeadbeef00" }), /selector is not allowlisted/);
  await assert.rejects(executor.execute({ ...request, valueWei: 1n }), /Native-token value/);
  await assert.rejects(executor.execute({ ...request, amountUsdGAtomic: 10_000_001n }), /outside policy/);
});

test("valid explicitly authorized request uses injected signer and broadcaster once", async () => {
  let signCalls = 0, broadcastCalls = 0, submitted = "";
  const raw = "0x" + "12".repeat(100);
  const expectedHash = keccak256(raw as `0x${string}`);
  const executor = createControlledExecutor({
    getPolicy: async () => policy({ executionEnabled: true, signingEnabled: true, broadcastingEnabled: true, quoteIssuanceEnabled: true }),
    signer: { signTransaction: async () => { signCalls++; return raw; } },
    broadcaster: { broadcastRawTransaction: async () => { broadcastCalls++; return expectedHash; } },
    journal: {
      ...journal(),
      markSubmitted: async (_key, hash) => { submitted = hash; },
    },
    now: () => 1_000_000,
  });
  const result = await executor.execute(request);
  assert.deepEqual(result, { status: "SUBMITTED", transactionHash: expectedHash });
  assert.equal(signCalls, 1);
  assert.equal(broadcastCalls, 1);
  assert.equal(submitted, expectedHash);
});

test("replayed execution key returns existing result without signing again", async () => {
  let signCalls = 0;
  const executor = createControlledExecutor({
    getPolicy: async () => policy({ executionEnabled: true, signingEnabled: true, broadcastingEnabled: true, quoteIssuanceEnabled: true }),
    signer: { signTransaction: async () => { signCalls++; return "0x" + "12".repeat(100); } },
    broadcaster: { broadcastRawTransaction: async () => "0x" + "c".repeat(64) },
    journal: { ...journal(), reserve: async () => "ALREADY_SUBMITTED" },
    now: () => 1_000_000,
  });
  assert.deepEqual(await executor.execute(request), { status: "ALREADY_SUBMITTED" });
  assert.equal(signCalls, 0);
});


test("broadcast transport failure preserves the deterministic hash for reconciliation", async () => {
  let failed = 0, submitted = "";
  const raw = "0x" + "12".repeat(100);
  const expectedHash = keccak256(raw as `0x${string}`);
  const executor = createControlledExecutor({
    getPolicy: async () => policy({ executionEnabled: true, signingEnabled: true, broadcastingEnabled: true, quoteIssuanceEnabled: true }),
    signer: { signTransaction: async () => raw },
    broadcaster: { broadcastRawTransaction: async () => { throw new Error("RPC timeout after request"); } },
    journal: {
      ...journal(),
      markSubmitted: async (_key, hash) => { submitted = hash; },
      markFailed: async () => { failed++; },
    },
    now: () => 1_000_000,
  });
  await assert.rejects(executor.execute({ ...request, idempotencyKey: "abc-broadcast-timeout-01" }), /RPC timeout/);
  assert.equal(submitted, expectedHash);
  assert.equal(failed, 0);
});
test("journal failure before broadcast prevents an ambiguous transaction submission", async () => {
  let failed = 0, broadcasts = 0;
  const executor = createControlledExecutor({
    getPolicy: async () => policy({ executionEnabled: true, signingEnabled: true, broadcastingEnabled: true, quoteIssuanceEnabled: true }),
    signer: { signTransaction: async () => "0x" + "12".repeat(100) },
    broadcaster: { broadcastRawTransaction: async () => { broadcasts++; return "0x" + "d".repeat(64); } },
    journal: { ...journal(), markSubmitted: async () => { throw new Error("database unavailable"); }, markFailed: async () => { failed++; } },
    now: () => 1_000_000,
  });
  await assert.rejects(executor.execute({ ...request, idempotencyKey: "abc-journal-ambiguous-01" }), /database unavailable/);
  assert.equal(failed, 0);
  assert.equal(broadcasts, 0);
});


test("already-queued payout execution does not require new quote issuance", async () => {
  const raw = "0x" + "34".repeat(100);
  const expectedHash = keccak256(raw as `0x${string}`);
  let broadcasts = 0;
  const executor = createControlledExecutor({
    getPolicy: async () => policy({
      executionEnabled: true, signingEnabled: true, broadcastingEnabled: true,
      quoteIssuanceEnabled: false,
    }),
    signer: { signTransaction: async () => raw },
    broadcaster: { broadcastRawTransaction: async () => { broadcasts++; return expectedHash; } },
    journal: journal(),
    now: () => 1_000_000,
  });
  const result = await executor.execute({ ...request, idempotencyKey: "abc-payout-quote-disabled-01" });
  assert.equal(result.status, "SUBMITTED");
  assert.equal(broadcasts, 1);
});
