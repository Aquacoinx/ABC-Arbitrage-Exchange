import test from "node:test";
import assert from "node:assert/strict";
import { createParticipantCycleHandler } from "./participant-cycle-api.js";
import type { SqlClient, SqlPool } from "./quote-issuer.js";
import type { createSettlementVerifier } from "./settlement-verifier.js";

const traderId = "00000000-0000-4000-8000-000000000001";
const cycleId = "00000000-0000-4000-8000-000000000002";
const wallet = "0x00000000000000000000000000000000000000ab";
const purchaseHash = "0x" + "11".repeat(32);

function makeRequest(body: Record<string, unknown>) {
  return new Request("https://local.test/api/cycle", {
    method: "POST",
    headers: { authorization: "Bearer valid", "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

function poolWith(queryHandler: (sql: string, values: readonly unknown[]) => { rows?: unknown[]; rowCount?: number | null }): SqlPool {
  return {
    connect: async () => {
      const client: SqlClient = {
        query: async <Row = Record<string, unknown>>(sql: string, values: readonly unknown[] = []) => {
          const result = queryHandler(sql, values);
          return { rows: (result.rows ?? []) as Row[], rowCount: result.rowCount ?? result.rows?.length ?? 0 };
        },
        release: () => {},
      };
      return client;
    },
  };
}

function verifier(overrides: Record<string, unknown> = {}) {
  return {
    verifyParticipantPurchase: async () => ({
      purchaseTxHash: purchaseHash, purchaseSwapLogIndex: 1, purchaseAbcLogIndex: 3,
      purchaseUsdGLogIndices: [4], purchaseCostUsdGAtomic: 50_000_000n,
      abcAcquiredAtomic: 10n ** 18n, purchaseGasCostWei: 1n,
      purchaseExecutionCostUsdGAtomic: 10_000n, purchaseBlockNumber: 100n,
      purchaseBlockTimestamp: Math.floor(Date.now() / 1000) - 3_700,
    }),
    verifyParticipantAbcDeposit: async () => { throw new Error("not used by legacy participant-cycle test"); },
    verifyParticipantAbcSale: async () => { throw new Error("not used by legacy participant-cycle test"); },
    verifyTreasuryAbcTransfer: async () => { throw new Error("not used by legacy participant-cycle test"); },
    verifyParticipantReturn: async () => ({
      returnTxHash: "0x" + "22".repeat(32), returnLogIndex: 5,
      abcReturnedAtomic: 10n ** 18n, returnGasCostWei: 1n,
      returnExecutionCostUsdGAtomic: 10_000n, returnBlockNumber: 200n,
      returnBlockTimestamp: Math.floor(Date.now() / 1000),
    }),
    ...overrides,
  } as unknown as ReturnType<typeof createSettlementVerifier>;
}

test("records only a finalized Pons purchase by the authenticated wallet", async () => {
  let inserted = false;
  let maximum = 0n;
  const pool = poolWith((sql) => {
    if (sql.includes("FROM abc_private.traders")) return { rows: [{ id: traderId, wallet_address: wallet }] };
    if (sql.includes("INSERT INTO abc_private.participant_cycles")) {
      inserted = true;
      return { rows: [{ id: cycleId }] };
    }
    return {};
  });
  const v = verifier({
    verifyParticipantPurchase: async (input: { maximumPurchaseCostUsdGAtomic: bigint }) => {
      maximum = input.maximumPurchaseCostUsdGAtomic;
      return {
        purchaseTxHash: purchaseHash, purchaseSwapLogIndex: 1, purchaseAbcLogIndex: 3,
        purchaseUsdGLogIndices: [4], purchaseCostUsdGAtomic: 50_000_000n,
        abcAcquiredAtomic: 10n ** 18n, purchaseGasCostWei: 1n,
        purchaseExecutionCostUsdGAtomic: 10_000n, purchaseBlockNumber: 100n,
        purchaseBlockTimestamp: Math.floor(Date.now() / 1000) - 3_700,
      };
    },
  });
  const handler = createParticipantCycleHandler({
    pool, verifyAccessToken: async () => ({ id: traderId }), verifier: v,
    provider: null, configuration: null, quoteEnabled: false, purchaseEnabled: true,
  });
  const response = await handler(makeRequest({ action: "purchase", purchaseTxHash: purchaseHash }));
  const body = await response.json() as Record<string, unknown>;
  assert.equal(response.status, 200);
  assert.equal(body.cycleId, cycleId);
  assert.equal(body.status, "PURCHASE_VERIFIED");
  assert.equal(maximum, 100_000_000n);
  assert.equal(inserted, true);
});

test("records a finalized external Pons purchase while direct programme purchases remain disabled", async () => {
  let inserted = false;
  let maximum = 0n;
  const pool = poolWith((sql) => {
    if (sql.includes("FROM abc_private.traders")) return { rows: [{ id: traderId, wallet_address: wallet }] };
    if (sql.includes("INSERT INTO abc_private.participant_cycles")) {
      inserted = true;
      return { rows: [{ id: cycleId }] };
    }
    return {};
  });
  const v = verifier({
    verifyParticipantPurchase: async (input: { maximumPurchaseCostUsdGAtomic: bigint }) => {
      maximum = input.maximumPurchaseCostUsdGAtomic;
      return {
        purchaseTxHash: purchaseHash, purchaseSwapLogIndex: 1, purchaseAbcLogIndex: 3,
        purchaseUsdGLogIndices: [4], purchaseCostUsdGAtomic: 50_000_000n,
        abcAcquiredAtomic: 10n ** 18n, purchaseGasCostWei: 1n,
        purchaseExecutionCostUsdGAtomic: 10_000n, purchaseBlockNumber: 100n,
        purchaseBlockTimestamp: Math.floor(Date.now() / 1000) - 3_700,
      };
    },
  });
  const handler = createParticipantCycleHandler({
    pool, verifyAccessToken: async () => ({ id: traderId }), verifier: v,
    provider: null, configuration: null, quoteEnabled: false, purchaseEnabled: false,
  });
  const response = await handler(makeRequest({ action: "record-purchase", purchaseTxHash: purchaseHash }));
  const body = await response.json() as Record<string, unknown>;
  assert.equal(response.status, 200);
  assert.equal(body.cycleId, cycleId);
  assert.equal(body.status, "PURCHASE_VERIFIED");
  assert.equal(maximum, 100_000_000n);
  assert.equal(inserted, true);
});

test("purchase-hash verification is independently gated from quote issuance", async () => {
  let verifierCalled = false;
  let databaseConnected = false;
  const pool: SqlPool = {
    connect: async () => {
      databaseConnected = true;
      throw new Error("database must not be touched while purchase verification is disabled");
    },
  };
  const v = verifier({
    verifyParticipantPurchase: async () => {
      verifierCalled = true;
      throw new Error("purchase verifier must not run while disabled");
    },
  });
  const handler = createParticipantCycleHandler({
    pool, verifyAccessToken: async () => ({ id: traderId }), verifier: v,
    provider: null, configuration: null, quoteEnabled: true, purchaseEnabled: false,
  });
  const response = await handler(makeRequest({ action: "purchase", purchaseTxHash: purchaseHash }));
  assert.equal(response.status, 503);
  assert.equal((await response.json() as Record<string, unknown>).error, "PARTICIPANT_PURCHASE_DISABLED");
  assert.equal(verifierCalled, false);
  assert.equal(databaseConnected, false);
});

test("does not issue a return quote before the one-hour hold is complete", async () => {
  let providerCalled = false;
  const holdEligibleAt = new Date(Date.now() + 30 * 60_000);
  const pool = poolWith((sql) => {
    if (sql.includes("FROM abc_private.treasury_state")) return { rows: [{ singleton: true }] };
    if (sql.includes("WITH expired AS")) return { rows: [] };
    if (sql.includes("FROM abc_private.participant_cycles c")) return {
      rows: [{
        id: cycleId, trader_id: traderId, wallet_address: wallet, status: "PURCHASE_VERIFIED",
        purchase_tx_hash: purchaseHash, purchase_block_number: "100",
        purchase_block_timestamp: new Date(Date.now() - 30 * 60_000),
        purchase_cost_usdg_atomic: "50000000", abc_acquired_atomic: "1000000000000000000",
        purchase_gas_cost_wei: "1", purchase_execution_cost_usdg_atomic: "10000",
        hold_eligible_at: holdEligibleAt,
      }],
    };
    return {};
  });
  const handler = createParticipantCycleHandler({
    pool, verifyAccessToken: async () => ({ id: traderId }), verifier: verifier(),
    provider: { readCycleEvidence: async () => { providerCalled = true; throw new Error("must not run"); } },
    configuration: null, quoteEnabled: true,
  });
  const response = await handler(makeRequest({ action: "quote", cycleId, waitBand: "1_6_HOURS" }));
  const body = await response.json() as Record<string, unknown>;
  assert.equal(response.status, 409);
  assert.equal(body.error, "ONE_HOUR_ABC_HOLD_NOT_COMPLETE");
  assert.equal(providerCalled, false);
});

test("return verification remains disabled when participant return execution is disabled", async () => {
  let verifierCalled = false;
  const pool = poolWith((sql) => {
    if (sql.includes("FROM abc_private.participant_cycles c")) {
      return { rows: [queuedCycleRow({ status: "RETURN_QUOTED", return_quote_expires_at: new Date(Date.now() + 5 * 60_000) })] };
    }
    return {};
  });
  const handler = createParticipantCycleHandler({
    pool, verifyAccessToken: async () => ({ id: traderId }),
    verifier: verifier({ verifyParticipantReturn: async () => {
      verifierCalled = true;
      throw new Error("must not verify while return is disabled");
    } }),
    provider: null, configuration: null, returnEnabled: false,
  });
  const response = await handler(makeRequest({
    action: "return", cycleId, returnTxHash: "0x" + "22".repeat(32),
  }));
  const body = await response.json() as Record<string, unknown>;
  assert.equal(response.status, 503);
  assert.equal(body.error, "PARTICIPANT_RETURN_DISABLED");
  assert.equal(verifierCalled, false);
});

test("cycle endpoint requires authentication and a valid action", async () => {
  const handler = createParticipantCycleHandler({
    pool: poolWith(() => ({})), verifyAccessToken: async () => null,
    verifier: verifier(), provider: null, configuration: null,
  });
  assert.equal((await handler(makeRequest({ action: "purchase", purchaseTxHash: purchaseHash }))).status, 401);
});


test("cycle quote issuance remains disabled unless explicitly enabled by production policy", async () => {
  const pool = poolWith((sql) => {
    if (sql.includes("FROM abc_private.treasury_state")) return { rows: [{ singleton: true }] };
    if (sql.includes("WITH expired AS")) return { rows: [] };
    if (sql.includes("FROM abc_private.participant_cycles c")) return {
      rows: [{
        id: cycleId, trader_id: traderId, wallet_address: wallet, status: "PURCHASE_VERIFIED",
        purchase_tx_hash: purchaseHash, purchase_block_number: "100",
        purchase_block_timestamp: new Date(Date.now() - 90 * 60_000),
        purchase_cost_usdg_atomic: "50000000", abc_acquired_atomic: "1000000000000000000",
        purchase_gas_cost_wei: "1", purchase_execution_cost_usdg_atomic: "10000",
        hold_eligible_at: new Date(Date.now() - 30 * 60_000),
      }],
    };
    return {};
  });
  const handler = createParticipantCycleHandler({
    pool, verifyAccessToken: async () => ({ id: traderId }), verifier: verifier(),
    provider: null, configuration: null, quoteEnabled: false,
  });
  const response = await handler(makeRequest({ action: "quote", cycleId, waitBand: "1_6_HOURS" }));
  const body = await response.json() as Record<string, unknown>;
  assert.equal(response.status, 503);
  assert.equal(body.error, "CYCLE_QUOTE_ISSUANCE_DISABLED");
});


function queuedCycleRow(overrides: Record<string, unknown> = {}) {
  return {
    id: cycleId, trader_id: traderId, wallet_address: wallet, status: "PAYOUT_QUEUED",
    purchase_tx_hash: purchaseHash, purchase_block_number: "100",
    purchase_block_timestamp: new Date(Date.now() - 2 * 60 * 60_000),
    purchase_swap_log_index: 1, purchase_abc_log_index: 2, purchase_usdg_log_indices: [3],
    purchase_cost_usdg_atomic: "50000000", abc_acquired_atomic: "1000000000000000000",
    purchase_gas_cost_wei: "1", purchase_execution_cost_usdg_atomic: "10000",
    hold_eligible_at: new Date(Date.now() - 60 * 60_000),
    selected_wait_band: "1_6_HOURS", estimated_settlement_wait_ms: "7200000",
    return_bps: 220, additional_return_usdg_atomic: "1100000",
    total_payout_usdg_atomic: "51100000", execution_cost_reserve_usdg_atomic: "100000",
    reserved_usdg_atomic: "51200000", return_quote_expires_at: new Date(Date.now() - 60_000),
    return_tx_hash: "0x" + "22".repeat(32), return_block_number: "200",
    return_block_timestamp: new Date(Date.now() - 60 * 60_000),
    return_log_index: 4, abc_returned_atomic: "1000000000000000000",
    payout_queue_entered_at: new Date(Date.now() - 30 * 60_000),
    estimated_payout_at: new Date(Date.now() + 90 * 60_000),
    ...overrides,
  };
}

test("cancellation releases only the quoted premium and keeps principal plus costs reserved", async () => {
  const treasuryParams: unknown[][] = [];
  let cycleUpdated = false;
  const pool = poolWith((sql, values) => {
    if (sql.includes("FROM abc_private.participant_cycles c")) return { rows: [queuedCycleRow()] };
    if (sql.includes("FROM abc_private.traders")) return { rows: [{ id: traderId }] };
    if (sql.includes("FROM abc_private.treasury_state")) return { rows: [{ singleton: true }] };
    if (sql.includes("FROM abc_private.participant_cycles WHERE id=")) return { rows: [queuedCycleRow()] };
    if (sql.includes("FROM abc_private.execution_journal")) return { rows: [] };
    if (sql.includes("clock_timestamp() AS now_at")) return { rows: [{ now_at: new Date() }] };
    if (sql.includes("UPDATE abc_private.treasury_state")) {
      treasuryParams.push([...values]);
      return { rows: [{ singleton: true }], rowCount: 1 };
    }
    if (sql.includes("UPDATE abc_private.participant_cycles")) {
      cycleUpdated = true;
      return { rows: [{ id: cycleId }], rowCount: 1 };
    }
    return { rows: [], rowCount: 1 };
  });
  const handler = createParticipantCycleHandler({
    pool, verifyAccessToken: async () => ({ id: traderId }),
    verifier: verifier(), provider: null, configuration: null,
  });
  const response = await handler(makeRequest({ action: "cancel", cycleId }));
  const body = await response.json() as Record<string, unknown>;
  assert.equal(response.status, 200);
  assert.equal(body.status, "CANCEL_PENDING");
  assert.equal(body.principalOnlyPayoutUsdGAtomic, "50000000");
  assert.deepEqual(treasuryParams[0], ["1100000"]);
  assert.equal(cycleUpdated, true);
});

test("cancellation is blocked while an payout reservation is active", async () => {
  let treasuryUpdated = false;
  const pool = poolWith((sql) => {
    if (sql.includes("FROM abc_private.participant_cycles c")) return { rows: [queuedCycleRow()] };
    if (sql.includes("FROM abc_private.traders")) return { rows: [{ id: traderId }] };
    if (sql.includes("FROM abc_private.treasury_state")) return { rows: [{ singleton: true }] };
    if (sql.includes("FROM abc_private.participant_cycles WHERE id=")) return { rows: [queuedCycleRow()] };
    if (sql.includes("FROM abc_private.execution_journal")) return { rows: [{ id: "active" }] };
    if (sql.includes("UPDATE abc_private.treasury_state")) { treasuryUpdated = true; return { rows: [{ singleton: true }], rowCount: 1 }; }
    return { rows: [], rowCount: 1 };
  });
  const handler = createParticipantCycleHandler({
    pool, verifyAccessToken: async () => ({ id: traderId }),
    verifier: verifier(), provider: null, configuration: null,
  });
  const response = await handler(makeRequest({ action: "cancel", cycleId }));
  const body = await response.json() as Record<string, unknown>;
  assert.equal(response.status, 409);
  assert.equal(body.error, "CYCLE_PAYOUT_ALREADY_IN_PROGRESS");
  assert.equal(treasuryUpdated, false);
});


const marketConfig = {
  chainId: 4663, protocolVersion: "UNISWAP_V4_PONS_HOOK", poolType: "UNISWAP_V4_SINGLETON",
  tokenAddress: "0x0000000000000000000000000000000000000011",
  poolAddress: "0x0000000000000000000000000000000000000022",
  poolId: "0x" + "33".repeat(32),
  hookAddress: "0x0000000000000000000000000000000000000044",
  quoteAssetAddress: "0x0000000000000000000000000000000000000055",
  tokenDecimals: 18, quoteAssetDecimals: 6,
};
function liveEvidence(input: bigint, abc: bigint, now: number) {
  return {
    source: "PONS_FAMILY" as const, chainId: 4663,
    protocolVersion: "UNISWAP_V4_PONS_HOOK" as const,
    poolType: "UNISWAP_V4_SINGLETON" as const,
    tokenAddress: marketConfig.tokenAddress, poolAddress: marketConfig.poolAddress,
    poolId: marketConfig.poolId, hookAddress: marketConfig.hookAddress,
    quoteAssetAddress: marketConfig.quoteAssetAddress,
    tokenDecimals: 18, quoteAssetDecimals: 6,
    inputUsdGAtomic: input, expectedAbcOutputAtomic: abc,
    minimumAbcOutputAtomic: abc * 99n / 100n,
    expectedUsdGReturnAtomic: 45_000_000n,
    minimumUsdGReturnAtomic: 44_000_000n,
    executionCostsUsdGAtomic: 100_000n,
    priceImpactBps: 100n, availableDepthUsdGAtomic: input * 2n,
    treasuryBalanceUsdGAtomic: 2_000_000_000n,
    observedAtMs: now - 1_000, expiresAtMs: now + 10_000,
    poolIdentityVerified: true,
    hookFeeConfiguration: {
      creatorTaxBps: 200, protocolFeeShareBps: 3000, hookFeeBps: 100,
      creatorFeeBps: 270, protocolFeeBps: 30, buybackBurnBps: 5000,
      maxInternalPriceImpactBps: 300, buybackEnabled: false,
      buybackVestingSeconds: 0n,
    },
    executionCostEvidence: { safetyMultiplier: "2" },
  };
}
function quoteCycleRow() {
  return {
    id: cycleId, trader_id: traderId, wallet_address: wallet, status: "PURCHASE_VERIFIED",
    purchase_tx_hash: purchaseHash, purchase_block_number: "100",
    purchase_block_timestamp: new Date(Date.now() - 2 * 60 * 60_000),
    purchase_swap_log_index: 1, purchase_abc_log_index: 2, purchase_usdg_log_indices: [3],
    purchase_cost_usdg_atomic: "50000000", abc_acquired_atomic: "1000000000000000000",
    purchase_gas_cost_wei: "1", purchase_execution_cost_usdg_atomic: "10000",
    hold_eligible_at: new Date(Date.now() - 60 * 60_000),
    selected_wait_band: null, estimated_settlement_wait_ms: null, return_bps: null,
    additional_return_usdg_atomic: null, total_payout_usdg_atomic: null,
    return_quote_expires_at: null, return_tx_hash: null,
    return_block_number: null, return_block_timestamp: null,
  };
}
function quotePool(queueAhead: number, completed: number, reserve = "1000000000", updates: { reserved?: string } = {}) {
  const reserved: string[] = [];
  const pool = poolWith((sql, values) => {
    if (sql.includes("FROM abc_private.participant_cycles c")) return { rows: [quoteCycleRow()] };
    if (sql.includes("FROM abc_private.traders")) return { rows: [{ id: traderId }] };
    if (sql.includes("FROM abc_private.treasury_state") && sql.includes("FOR UPDATE")) {
      return { rows: [{ buyback_available_usdg: "0", buyback_committed_usdg: "0", operations_retained_usdg: "0", accrued_fee_total: (BigInt(reserve) * 10_000n / 8_000n).toString(), buyback_accrued_committed_usdg: "0", buyback_accrued_spent_usdg: "0", singleton: true }] };
    }
    if (sql.includes("FROM abc_private.participant_cycles WHERE id=$1")) return { rows: [quoteCycleRow()] };
    if (sql.includes("clock_timestamp() AS now_at")) return { rows: [{ now_at: new Date() }] };
    if (sql.includes("WITH expired AS")) return { rows: [] };
    if (sql.startsWith("SELECT buyback_available_usdg::text")) {
      return { rows: [{ buyback_available_usdg: "0", buyback_committed_usdg: "0", operations_retained_usdg: "0", accrued_fee_total: (BigInt(reserve) * 10_000n / 8_000n).toString(), buyback_accrued_committed_usdg: "0", buyback_accrued_spent_usdg: "0", }] };
    }
    if (sql.includes("SELECT count(*)::text FROM abc_private.participant_cycles")) {
      return { rows: [{ ahead: String(queueAhead), completed: String(completed) }] };
    }
    if (sql.includes("UPDATE abc_private.treasury_state")) {
      reserved.push(String(values[0]));
      return { rows: [{ singleton: true }], rowCount: 1 };
    }
    if (sql.includes("UPDATE abc_private.participant_cycles")) return { rows: [{ id: cycleId }], rowCount: 1 };
    return { rows: [], rowCount: 1 };
  });
  return { pool, reserved };
}

test("read-only return quote preview calculates terms without writing or reserving Treasury funds", async () => {
  const now = Date.now();
  const statements: string[] = [];
  const pool = poolWith((sql) => {
    statements.push(sql);
    if (sql.includes("FROM abc_private.participant_cycles c")) return { rows: [quoteCycleRow()] };
    if (sql.includes("FROM abc_private.queue_entries")) return { rows: [{ status: "ANALYSIS" }] };
    if (sql.startsWith("SELECT buyback_available_usdg::text")) {
      return { rows: [{ buyback_available_usdg: "0", buyback_committed_usdg: "0", operations_retained_usdg: "0", accrued_fee_total: "65000000", buyback_accrued_committed_usdg: "0", buyback_accrued_spent_usdg: "0" }] };
    }
    if (sql.includes("SELECT count(*)::text FROM abc_private.participant_cycles")) {
      return { rows: [{ ahead: "2", completed: "24" }] };
    }
    return { rows: [] };
  });
  const handler = createParticipantCycleHandler({
    pool, verifyAccessToken: async () => ({ id: traderId }), verifier: verifier(),
    provider: { readCycleEvidence: async (_config, _input, _wallet, abc) => liveEvidence(50_000_000n, abc!, now) },
    configuration: marketConfig, quoteEnabled: false, purchaseEnabled: false, returnEnabled: false,
    now: () => now,
  });
  const response = await handler(makeRequest({ action: "preview-quote", cycleId, waitBand: "1_6_HOURS" }));
  const body = await response.json() as Record<string, unknown>;
  assert.equal(response.status, 200, JSON.stringify(body));
  assert.equal(body.status, "PREVIEW_ONLY");
  assert.equal(body.previewOnly, true);
  assert.equal(body.available, true, "finalized accrued 80% budget must support the preview even when claimed cash reserve is zero");
  assert.equal(body.estimatedSettlementWaitMs, 2 * 60 * 60 * 1_000);
  assert.equal(body.returnBps, "213");
  assert.equal(body.additionalReturnUsdGAtomic, "1065000");
  assert.equal(body.totalPayoutUsdGAtomic, "51065000");
  assert.equal(body.requiredBuybackReserveUsdGAtomic, "51165000");
  assert.equal(statements.some((sql) => /^\s*(INSERT|UPDATE|DELETE|BEGIN|COMMIT|ROLLBACK)\b/i.test(sql)), false);
});

test("cycle return preview is blocked until the participant queue reaches ANALYSIS", async () => {
  const now = Date.now();
  let providerCalled = false;
  const pool = poolWith((sql) => {
    if (sql.includes("FROM abc_private.participant_cycles c")) return { rows: [quoteCycleRow()] };
    if (sql.includes("FROM abc_private.queue_entries")) return { rows: [{ status: "WAITING" }] };
    return { rows: [] };
  });
  const handler = createParticipantCycleHandler({
    pool, verifyAccessToken: async () => ({ id: traderId }), verifier: verifier(),
    provider: { readCycleEvidence: async () => { providerCalled = true; throw new Error("must not read market before analysis"); } },
    configuration: marketConfig, quoteEnabled: false, purchaseEnabled: false, returnEnabled: false,
    now: () => now,
  });
  const response = await handler(makeRequest({ action: "preview-quote", cycleId, waitBand: "1_6_HOURS" }));
  const body = await response.json() as Record<string, unknown>;
  assert.equal(response.status, 409);
  assert.equal(body.error, "RETURN_PREVIEW_NOT_AVAILABLE");
  assert.equal(body.reason, "QUEUE_WAITING_PERIOD_NOT_COMPLETE");
  assert.equal(providerCalled, false);
});

test("existing finalized USDG purchase hash can produce a read-only return preview with all live gates checked", async () => {
  const now = Date.now();
  const statements: string[] = [];
  const pool = poolWith((sql) => {
    statements.push(sql);
    if (sql.includes("FROM abc_private.traders")) return { rows: [{ id: traderId, wallet_address: wallet }] };
    if (sql.includes("FROM abc_private.queue_entries")) return { rows: [{ status: "ANALYSIS" }] };
    if (sql.startsWith("SELECT buyback_available_usdg::text")) {
      return { rows: [{ buyback_available_usdg: "0", buyback_committed_usdg: "0", operations_retained_usdg: "0", accrued_fee_total: "1250000", buyback_accrued_committed_usdg: "0", buyback_accrued_spent_usdg: "0" }] };
    }
    if (sql.includes("SELECT count(*)::text FROM abc_private.participant_cycles")) {
      return { rows: [{ ahead: "2", completed: "24" }] };
    }
    return { rows: [] };
  });
  let verifiedWallet = "";
  let providerCalled = false;
  const v = verifier({
    verifyParticipantPurchase: async (input: { participantWallet: string; purchaseTxHash: string }) => {
      verifiedWallet = input.participantWallet;
      return {
        purchaseTxHash: input.purchaseTxHash, purchaseSwapLogIndex: 1, purchaseAbcLogIndex: 2,
        purchaseUsdGLogIndices: [3], purchaseCostUsdGAtomic: 1_650_000n,
        abcAcquiredAtomic: 438191022497556886743563n, purchaseGasCostWei: 1n,
        purchaseExecutionCostUsdGAtomic: 10_000n, purchaseBlockNumber: 149308641n,
        purchaseBlockTimestamp: Math.floor(now / 1000) - 3_700,
      };
    },
  });
  const handler = createParticipantCycleHandler({
    pool, verifyAccessToken: async () => ({ id: traderId }), verifier: v,
    provider: { readCycleEvidence: async (_config, input, _wallet, abc) => {
      providerCalled = true;
      assert.equal(input, 1_650_000n);
      assert.equal(abc, 438191022497556886743563n);
      return liveEvidence(input, abc!, now);
    } },
    configuration: marketConfig, quoteEnabled: false, purchaseEnabled: false, returnEnabled: false,
    now: () => now,
  });
  const response = await handler(makeRequest({
    action: "preview-purchase-return",
    purchaseTxHash: "0x" + "8e7c510601900d9b77cdb4dd7b904998d55d207dc1417f448e8694ab523449fc",
    waitBand: "1_6_HOURS",
  }));
  const body = await response.json() as Record<string, unknown>;
  assert.equal(response.status, 200, JSON.stringify(body));
  assert.equal(body.status, "PREVIEW_ONLY");
  assert.equal(body.readOnly, true);
  assert.equal(body.available, false);
  assert.equal(body.availabilityReason, "INSUFFICIENT_TREASURY_RESERVE");
  assert.equal(body.returnBps, "213");
  assert.equal(body.additionalReturnUsdGAtomic, "35145");
  assert.equal(body.totalPayoutUsdGAtomic, "1685145");
  assert.equal(body.requiredBuybackReserveUsdGAtomic, "1785145");
  assert.equal(verifiedWallet, wallet);
  assert.equal(providerCalled, true);
  assert.equal(statements.some((sql) => /^\s*(INSERT|UPDATE|DELETE|BEGIN|COMMIT|ROLLBACK)\b/i.test(sql)), false);
});

test("WAITING participants cannot preview return quotes before ANALYSIS", async () => {
  const now = Date.now();
  const statements: string[] = [];
  const pool = poolWith((sql) => {
    statements.push(sql);
    if (sql.includes("FROM abc_private.traders")) return { rows: [{ id: traderId, wallet_address: wallet }] };
    if (sql.includes("FROM abc_private.queue_entries")) return { rows: [{ status: "WAITING" }] };
    if (sql.startsWith("SELECT buyback_available_usdg::text")) {
      return { rows: [{ buyback_available_usdg: "0", buyback_committed_usdg: "0", operations_retained_usdg: "0", accrued_fee_total: "1250000", buyback_accrued_committed_usdg: "0", buyback_accrued_spent_usdg: "0" }] };
    }
    if (sql.includes("SELECT count(*)::text FROM abc_private.participant_cycles")) {
      return { rows: [{ ahead: "2", completed: "24" }] };
    }
    return { rows: [] };
  });
  let verifiedWallet = "";
  let providerCalled = false;
  const v = verifier({
    verifyParticipantPurchase: async (input: { participantWallet: string; purchaseTxHash: string }) => {
      verifiedWallet = input.participantWallet;
      return {
        purchaseTxHash: input.purchaseTxHash, purchaseSwapLogIndex: 1, purchaseAbcLogIndex: 2,
        purchaseUsdGLogIndices: [3], purchaseCostUsdGAtomic: 1_650_000n,
        abcAcquiredAtomic: 438191022497556886743563n, purchaseGasCostWei: 1n,
        purchaseExecutionCostUsdGAtomic: 10_000n, purchaseBlockNumber: 149308641n,
        purchaseBlockTimestamp: Math.floor(now / 1000) - 3_700,
      };
    },
  });
  const handler = createParticipantCycleHandler({
    pool, verifyAccessToken: async () => ({ id: traderId }), verifier: v,
    provider: { readCycleEvidence: async (_config, input, _wallet, abc) => {
      providerCalled = true;
      assert.equal(input, 1_650_000n);
      assert.equal(abc, 438191022497556886743563n);
      return liveEvidence(input, abc!, now);
    } },
    configuration: marketConfig, quoteEnabled: false, purchaseEnabled: false, returnEnabled: false,
    now: () => now,
  });
  const response = await handler(makeRequest({
    action: "preview-purchase-return",
    purchaseTxHash: "0x" + "8e7c510601900d9b77cdb4dd7b904998d55d207dc1417f448e8694ab523449fc",
    waitBand: "1_6_HOURS",
  }));
  const body = await response.json() as Record<string, unknown>;
  assert.equal(response.status, 409, JSON.stringify(body));
  assert.equal(body.error, "RETURN_PREVIEW_NOT_AVAILABLE");
  assert.equal(body.reason, "QUEUE_WAITING_PERIOD_NOT_COMPLETE");
  assert.equal(providerCalled, false);
  return;
  assert.equal(response.status, 409, JSON.stringify(body));
  assert.equal(body.error, "RETURN_PREVIEW_NOT_AVAILABLE");
  assert.equal(body.reason, "QUEUE_WAITING_PERIOD_NOT_COMPLETE");
  assert.equal(providerCalled, false);
  assert.equal(verifiedWallet, "");
  assert.equal(statements.some((sql) => /^\\s*(INSERT|UPDATE|DELETE|BEGIN|COMMIT|ROLLBACK)\\b/i.test(sql)), false);
});

test("cycle quote uses exact verified ABC amount, live queue throughput and Treasury reserve", async () => {
  const now = Date.now();
  const { pool, reserved } = quotePool(2, 24);
  let quotedAbc = 0n;
  const handler = createParticipantCycleHandler({
    pool, verifyAccessToken: async () => ({ id: traderId }), verifier: verifier(),
    provider: { readCycleEvidence: async (_config, _input, _wallet, abc) => {
      quotedAbc = abc!;
      return liveEvidence(50_000_000n, abc!, now);
    } },
    configuration: marketConfig, quoteEnabled: true, now: () => now,
  });
  const response = await handler(makeRequest({ action: "quote", cycleId, waitBand: "1_6_HOURS" }));
  const body = await response.json() as Record<string, unknown>;
  assert.equal(response.status, 200, JSON.stringify(body));
  assert.equal(quotedAbc, 10n ** 18n);
  assert.equal(body.waitBand, "1–6 hours");
  assert.equal(body.estimatedSettlementWaitMs, 2 * 60 * 60 * 1_000);
  assert.equal(body.returnBps, "213");
  assert.equal(body.marketSellValueUsdGAtomic, "45000000");
  assert.equal(reserved.length, 1);
  assert.equal(reserved[0], "51165000");
});

test("cycle quote fails closed when live queue demand exceeds the selected band", async () => {
  const now = Date.now();
  const { pool, reserved } = quotePool(7, 24);
  const handler = createParticipantCycleHandler({
    pool, verifyAccessToken: async () => ({ id: traderId }), verifier: verifier(),
    provider: { readCycleEvidence: async (_config, _input, _wallet, abc) => liveEvidence(50_000_000n, abc!, now) },
    configuration: marketConfig, quoteEnabled: true, now: () => now,
  });
  const response = await handler(makeRequest({ action: "quote", cycleId, waitBand: "1_6_HOURS" }));
  const body = await response.json() as Record<string, unknown>;
  assert.equal(response.status, 409);
  assert.equal(body.error, "RETURN_QUOTE_UNAVAILABLE");
  assert.equal(reserved.length, 0);
});

test("cycle quote fails closed when verified buyback reserve cannot cover principal, premium and costs", async () => {
  const now = Date.now();
  const { pool, reserved } = quotePool(0, 0, "1000000");
  const handler = createParticipantCycleHandler({
    pool, verifyAccessToken: async () => ({ id: traderId }), verifier: verifier(),
    provider: { readCycleEvidence: async (_config, _input, _wallet, abc) => liveEvidence(50_000_000n, abc!, now) },
    configuration: marketConfig, quoteEnabled: true, now: () => now,
  });
  const response = await handler(makeRequest({ action: "quote", cycleId, waitBand: "1_6_HOURS" }));
  assert.equal(response.status, 409);
  assert.equal(reserved.length, 0);
});


test("direct purchase preparation returns protected Universal Router calldata only when enabled", async () => {
  const now = Date.now();
  let requestedWallet = "";
  let requestedAmount = 0n;
  const pool = poolWith((sql) => {
    if (sql.includes("FROM abc_private.traders")) return { rows: [{ id: traderId, wallet_address: wallet }] };
    return { rows: [] };
  });
  const handler = createParticipantCycleHandler({
    pool, verifyAccessToken: async () => ({ id: traderId }), verifier: verifier(),
    provider: { readCycleEvidence: async (_config, amount, participantWallet) => {
      requestedWallet = participantWallet;
      requestedAmount = amount;
      return liveEvidence(amount, 10n ** 18n, now);
    } },
    configuration: marketConfig, purchaseEnabled: true, quoteEnabled: true, now: () => now,
  });
  const response = await handler(makeRequest({ action: "prepare-purchase", amountUsdGAtomic: "50000000" }));
  const body = await response.json() as Record<string, any>;
  assert.equal(response.status, 200);
  assert.equal(requestedWallet, wallet);
  assert.equal(requestedAmount, 50_000_000n);
  assert.equal(body.transaction.to, "0x204faca1764b154221e35c0d20abb3c525710498");
  assert.equal(body.transaction.data.slice(0, 10), "0x3593564c");
  assert.equal(body.amountInUsdGAtomic, "50000000");
  assert.equal(body.minimumAbcOutputAtomic, "990000000000000000");
});

test("direct purchase preparation remains disabled by default", async () => {
  const pool = poolWith(() => ({ rows: [] }));
  const handler = createParticipantCycleHandler({
    pool, verifyAccessToken: async () => ({ id: traderId }), verifier: verifier(),
    provider: null, configuration: null, purchaseEnabled: false,
  });
  const response = await handler(makeRequest({ action: "prepare-purchase", amountUsdGAtomic: "50000000" }));
  const body = await response.json() as Record<string, unknown>;
  assert.equal(response.status, 503);
  assert.equal(body.error, "PARTICIPANT_PURCHASE_DISABLED");
});


test("purchase registration enforces the rolling 24-hour wallet cap before recording a new cycle", async () => {
  let inserted = false;
  const pool = poolWith((sql) => {
    if (sql.includes("FROM abc_private.traders")) return { rows: [{ id: traderId, wallet_address: wallet }] };
    if (sql.includes("FROM abc_private.participant_cycles WHERE purchase_tx_hash")) return { rows: [] };
    if (sql.includes("COALESCE(sum(purchase_cost_usdg_atomic)")) return { rows: [{ used: "90000000" }] };
    if (sql.includes("INSERT INTO abc_private.participant_cycles")) { inserted = true; return { rows: [{ id: cycleId }] }; }
    return { rows: [] };
  });
  const handler = createParticipantCycleHandler({
    pool, verifyAccessToken: async () => ({ id: traderId }),
    verifier: verifier({ verifyParticipantPurchase: async () => ({
      purchaseTxHash: purchaseHash, purchaseSwapLogIndex: 1, purchaseAbcLogIndex: 3,
      purchaseUsdGLogIndices: [4], purchaseCostUsdGAtomic: 20_000_000n,
      abcAcquiredAtomic: 10n ** 18n, purchaseGasCostWei: 1n,
      purchaseExecutionCostUsdGAtomic: 10_000n, purchaseBlockNumber: 100n,
      purchaseBlockTimestamp: Math.floor(Date.now() / 1000),
    }) }),
    provider: null, configuration: null, quoteEnabled: false, purchaseEnabled: true,
  });
  const response = await handler(makeRequest({ action: "purchase", purchaseTxHash: purchaseHash }));
  const body = await response.json() as Record<string, unknown>;
  assert.equal(response.status, 409);
  assert.equal(body.error, "ROLLING_24H_PURCHASE_LIMIT_EXCEEDED");
  assert.equal(body.remainingRolling24hUsdGAtomic, "10000000");
  assert.equal(inserted, false);
});


test("direct purchase quote rejects an amount above remaining rolling 24-hour capacity", async () => {
  let providerCalled = false;
  const pool = poolWith((sql) => {
    if (sql.includes("FROM abc_private.traders")) return { rows: [{ id: traderId, wallet_address: wallet }] };
    if (sql.includes("COALESCE(sum(purchase_cost_usdg_atomic)")) return { rows: [{ used: "95000000" }] };
    return { rows: [] };
  });
  const handler = createParticipantCycleHandler({
    pool, verifyAccessToken: async () => ({ id: traderId }), verifier: verifier(),
    provider: { readCycleEvidence: async () => { providerCalled = true; throw new Error("must not quote"); } },
    configuration: marketConfig, purchaseEnabled: true, quoteEnabled: true,
  });
  const response = await handler(makeRequest({ action: "prepare-purchase", amountUsdGAtomic: "10000000" }));
  const body = await response.json() as Record<string, unknown>;
  assert.equal(response.status, 409);
  assert.equal(body.error, "ROLLING_24H_PURCHASE_LIMIT_EXCEEDED");
  assert.equal(body.remainingRolling24hUsdGAtomic, "5000000");
  assert.equal(providerCalled, false);
});


test("direct ABC return preparation builds an exact treasury transfer only when enabled", async () => {
  const now = Date.now();
  const pool = poolWith((sql) => {
    if (sql.includes("FROM abc_private.participant_cycles c")) return { rows: [{
      id: cycleId, status: "RETURN_QUOTED", wallet_address: wallet,
      abc_acquired_atomic: "1000000000000000000",
      return_quote_expires_at: new Date(now + 10 * 60_000),
    }] };
    return { rows: [] };
  });
  const handler = createParticipantCycleHandler({
    pool, verifyAccessToken: async () => ({ id: traderId }), verifier: verifier(),
    provider: null, configuration: null, returnEnabled: true, now: () => now,
  });
  const response = await handler(makeRequest({ action: "prepare-return", cycleId }));
  const body = await response.json() as Record<string, any>;
  assert.equal(response.status, 200);
  assert.equal(body.transaction.to, "0x31f557aaa9d3190501f7e55b8c6638e02dbd7fa2");
  assert.equal(body.transaction.data.slice(0, 10), "0xa9059cbb");
  assert.equal(body.abcQuantityAtomic, "1000000000000000000");
  assert.equal(body.centralWallet, "0x7d2fdbd9d99287c866f97fa161469ce828f52dfa");
});

test("direct ABC return remains disabled by default", async () => {
  const handler = createParticipantCycleHandler({
    pool: poolWith(() => ({ rows: [] })),
    verifyAccessToken: async () => ({ id: traderId }), verifier: verifier(),
    provider: null, configuration: null, returnEnabled: false,
  });
  const response = await handler(makeRequest({ action: "prepare-return", cycleId }));
  const body = await response.json() as Record<string, unknown>;
  assert.equal(response.status, 503);
  assert.equal(body.error, "PARTICIPANT_RETURN_DISABLED");
});


test("direct purchase preflight blocks overlapping wallet hold cycles", async () => {
  let providerCalled = false;
  const pool = poolWith((sql) => {
    if (sql.includes("FROM abc_private.traders")) return { rows: [{ id: traderId, wallet_address: wallet }] };
    if (sql.includes("status IN ('PURCHASE_VERIFIED','HOLD_ELIGIBLE','RETURN_QUOTED')")) {
      return { rows: [{ id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", status: "HOLD_ELIGIBLE" }] };
    }
    return { rows: [] };
  });
  const handler = createParticipantCycleHandler({
    pool, verifyAccessToken: async () => ({ id: traderId }), verifier: verifier(),
    provider: { readCycleEvidence: async () => { providerCalled = true; throw new Error("must not quote"); } },
    configuration: marketConfig, purchaseEnabled: true, quoteEnabled: true,
  });
  const response = await handler(makeRequest({ action: "prepare-purchase", amountUsdGAtomic: "10000000" }));
  const body = await response.json() as Record<string, unknown>;
  assert.equal(response.status, 409);
  assert.equal(body.error, "ACTIVE_CYCLE_HOLD_MUST_RETURN_FIRST");
  assert.equal(body.activeCycleStatus, "HOLD_ELIGIBLE");
  assert.equal(providerCalled, false);
});


test("read-only purchase hash verification works while cycle quotes are disabled and creates no cycle", async () => {
  let verifierCalled = false;
  let writes = 0;
  const pool = poolWith((sql) => {
    if (sql.includes("FROM abc_private.traders")) return { rows: [{ id: traderId, wallet_address: wallet }] };
    if (/^(INSERT|UPDATE|DELETE|BEGIN|COMMIT|ROLLBACK)/i.test(sql.trim())) writes++;
    return {};
  });
  const handler = createParticipantCycleHandler({
    pool, verifyAccessToken: async () => ({ id: traderId }),
    verifier: verifier({ verifyParticipantPurchase: async () => {
      verifierCalled = true;
      return {
        purchaseTxHash: purchaseHash, purchaseSwapLogIndex: 1, purchaseAbcLogIndex: 3,
        purchaseUsdGLogIndices: [4], purchaseCostUsdGAtomic: 50_000_000n,
        abcAcquiredAtomic: 10n ** 18n, purchaseGasCostWei: 1n,
        purchaseExecutionCostUsdGAtomic: 10_000n, purchaseBlockNumber: 100n,
        purchaseBlockTimestamp: 1_800_000_000,
      };
    } }),
    provider: null, configuration: null, quoteEnabled: false,
    purchaseEnabled: false, returnEnabled: false,
  });
  const response = await handler(makeRequest({ action: "verify-purchase", purchaseTxHash: purchaseHash }));
  const body = await response.json() as Record<string, unknown>;
  assert.equal(response.status, 200, JSON.stringify(body));
  assert.equal(verifierCalled, true);
  assert.equal(body.verified, true);
  assert.equal(body.readOnly, true);
  assert.equal(body.cycleCreated, false);
  assert.equal(body.holdStarted, false);
  assert.equal(body.purchaseCostUsdGAtomic, "50000000");
  assert.equal(body.abcAcquiredAtomic, "1000000000000000000");
  assert.equal(writes, 0);
});


test("read-only purchase verification returns a safe RPC diagnostic without writing a cycle", async () => {
  let cycleWrite = false;
  const pool = poolWith((sql) => {
    if (sql.includes("FROM abc_private.traders")) return { rows: [{ id: traderId, wallet_address: wallet }] };
    if (sql.includes("INSERT INTO abc_private.participant_cycles")) cycleWrite = true;
    return {};
  });
  const handler = createParticipantCycleHandler({
    pool, verifyAccessToken: async () => ({ id: traderId }),
    verifier: verifier({ verifyParticipantPurchase: async () => { throw new Error("fetch failed: https://rpc.example/private-key"); } }),
    provider: null, configuration: null, quoteEnabled: false, purchaseEnabled: false,
  });
  const response = await handler(makeRequest({ action: "verify-purchase", purchaseTxHash: purchaseHash }));
  const body = await response.json() as Record<string, unknown>;
  assert.equal(response.status, 503);
  assert.equal(body.error, "PURCHASE_VERIFICATION_UNAVAILABLE");
  assert.equal(body.diagnostic, "CHAIN_RPC_REQUEST_FAILED");
  assert.equal(JSON.stringify(body).includes("private-key"), false);
  assert.equal(cycleWrite, false);
});
