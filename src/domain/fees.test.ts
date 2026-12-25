import test from "node:test";
import assert from "node:assert/strict";
import { calculateCreatorFeeUsdG, calculatePonsFeeBreakdown } from "./fees.js";

test("splits a 3% Pons fee into 2.7% project revenue and 0.3% protocol revenue", () => {
  const result = calculatePonsFeeBreakdown({ tradeId: "t1", notionalUsdG: 100_000n, eligible: true });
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

test("arbitrage allocation can be reduced to 50% without changing Pons fee rates", () => {
  const result = calculatePonsFeeBreakdown(
    { tradeId: "t2", notionalUsdG: 100_000n, eligible: true }, 5_000n,
  );
  assert.equal(result.totalFeeUsdG, 3_000n);
  assert.equal(result.projectRevenueUsdG, 2_700n);
  assert.equal(result.arbitrageAllocationUsdG, 1_350n);
  assert.equal(result.retainedProjectUsdG, 1_350n);
});

test("does not accrue fees on ineligible trades", () => {
  const result = calculatePonsFeeBreakdown({ tradeId: "t3", notionalUsdG: 100_000n, eligible: false });
  assert.equal(result.totalFeeUsdG, 0n);
  assert.equal(result.projectRevenueUsdG, 0n);
});

test("rejects an invalid arbitrage allocation", () => {
  assert.throws(() => calculatePonsFeeBreakdown(
    { tradeId: "t4", notionalUsdG: 100_000n, eligible: true }, 10_001n,
  ), /between 0 and 10000/);
});
