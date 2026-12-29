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
    provider: null, configuration: null,
  });
  const response = await handler(makeRequest({ action: "purchase", purchaseTxHash: purchaseHash }));
  const body = await response.json() as Record<string, unknown>;
  assert.equal(response.status, 200);
  assert.equal(body.cycleId, cycleId);
  assert.equal(body.status, "PURCHASE_VERIFIED");
  assert.equal(maximum, 100_000_000n);
  assert.equal(inserted, true);
});

test("does not issue a return quote before the one-hour hold is complete", async () => {
  let providerCalled = false;
  const holdEligibleAt = new Date(Date.now() + 30 * 60_000);
  const pool = poolWith((sql) => {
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

test("cycle endpoint requires authentication and a valid action", async () => {
  const handler = createParticipantCycleHandler({
    pool: poolWith(() => ({})), verifyAccessToken: async () => null,
    verifier: verifier(), provider: null, configuration: null,
  });
  assert.equal((await handler(makeRequest({ action: "purchase", purchaseTxHash: purchaseHash }))).status, 401);
});


test("cycle quote issuance remains disabled unless explicitly enabled by production policy", async () => {
  const pool = poolWith((sql) => {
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
