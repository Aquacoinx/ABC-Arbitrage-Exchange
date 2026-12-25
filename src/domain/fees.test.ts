import test from "node:test";
import assert from "node:assert/strict";
import { ARBITRAGE_ALLOCATION_BPS, calculateCreatorFeeUsdG, calculatePonsFeeBreakdown } from "./fees.js";

test("splits the 3% Pons fee into 2.7% project revenue and 0.3% Pons revenue, allocating exactly 80% of project revenue", () => {
  const result = calculatePonsFeeBreakdown({ tradeId: "t1", notionalUsdG: 100_000n, eligible: true });
  assert.equal(ARBITRAGE_ALLOCATION_BPS, 8_000n);
  assert.equal(result.totalFeeUsdG, 3_000n);
  assert.equal(result.creatorTaxUsdG, 2_000n);
  assert.equal(result.hookFeeUsdG, 1_000n);
  assert.equal(result.projectHookShareUsdG, 700n);
  assert.equal(result.ponsProtocolShareUsdG, 300n);
  assert.equal(result.projectRevenueUsdG, 2_700n);
  assert.equal(result.arbitrageAllocationUsdG, 2_160n);
  assert.equal(result.retainedProjectUsdG, 540n);
  assert.equal(calculateCreatorFeeUsdG({ tradeId: "t1", notionalUsdG: 100_000n, eligible: true }), 2_700n);
});

test("does not accrue fees or arbitrage allocation on ineligible trades", () => {
  const result = calculatePonsFeeBreakdown({ tradeId: "t2", notionalUsdG: 100_000n, eligible: false });
  assert.equal(result.totalFeeUsdG, 0n);
  assert.equal(result.projectRevenueUsdG, 0n);
  assert.equal(result.arbitrageAllocationUsdG, 0n);
});
