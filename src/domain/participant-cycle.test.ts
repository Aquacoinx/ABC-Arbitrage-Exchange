import test from "node:test";
import assert from "node:assert/strict";
import {
  MAX_CYCLE_PURCHASE_USDG_ATOMIC,
  MAX_CYCLE_PAYOUT_USDG_ATOMIC,
  USDG_ATOMIC_PER_USD,
  MIN_ABC_HOLD_MS,
  MIN_SETTLEMENT_WAIT_MS,
  MAX_SETTLEMENT_WAIT_MS,
  calculateCyclePayout,
  getCycleHoldEligibility,
  validateCyclePurchaseAmount,
  validateSettlementWaitMs,
} from "./participant-cycle.js";

test("cycle purchase cap is per cycle and permits separate cycles", () => {
  validateCyclePurchaseAmount(100_000_000n);
  assert.equal(MAX_CYCLE_PURCHASE_USDG_ATOMIC, 100_000_000n);
  assert.throws(() => validateCyclePurchaseAmount(100_000_001n), /100_USDG/);
  assert.throws(() => validateCyclePurchaseAmount(0n), /100_USDG/);
});

test("ABC is not eligible for return before one full hour", () => {
  const purchasedAt = 1_000_000;
  const early = getCycleHoldEligibility(purchasedAt, purchasedAt + MIN_ABC_HOLD_MS - 1);
  assert.equal(early.eligible, false);
  assert.equal(early.remainingMs, 1);
  const ready = getCycleHoldEligibility(purchasedAt, purchasedAt + MIN_ABC_HOLD_MS);
  assert.equal(ready.eligible, true);
  assert.equal(ready.remainingMs, 0);
});

test("settlement queue estimate is bounded from one to 24 hours", () => {
  validateSettlementWaitMs(MIN_SETTLEMENT_WAIT_MS);
  validateSettlementWaitMs(MAX_SETTLEMENT_WAIT_MS);
  assert.throws(() => validateSettlementWaitMs(MIN_SETTLEMENT_WAIT_MS - 1), /1_AND_24_HOURS/);
  assert.throws(() => validateSettlementWaitMs(MAX_SETTLEMENT_WAIT_MS + 1), /1_AND_24_HOURS/);
});

test("completion pays principal plus accepted premium", () => {
  const payout = calculateCyclePayout({
    principalUsdGAtomic: 100_000_000n,
    acceptedReturnBps: 300n,
    exit: "COMPLETION",
  });
  assert.equal(payout.additionalUsdGAtomic, 3_000_000n);
  assert.equal(payout.totalUsdGAtomic, 103_000_000n);
});

test("cancellation returns principal only, even when a premium was quoted", () => {
  const payout = calculateCyclePayout({
    principalUsdGAtomic: 100_000_000n,
    acceptedReturnBps: 500n,
    exit: "CANCELLATION",
  });
  assert.equal(payout.additionalUsdGAtomic, 0n);
  assert.equal(payout.totalUsdGAtomic, 100_000_000n);
});

test("invalid return rates and timestamps fail closed", () => {
  assert.throws(() => calculateCyclePayout({
    principalUsdGAtomic: 100_000_000n,
    acceptedReturnBps: 501n,
    exit: "COMPLETION",
  }), /2_AND_5_PERCENT/);
  assert.throws(() => getCycleHoldEligibility(-1, 0), /INVALID_CYCLE_HOLD_TIMESTAMP/);
});


test("participant cycle payout cap is 105 USDG", () => {
  assert.equal(MAX_CYCLE_PAYOUT_USDG_ATOMIC, 105n * USDG_ATOMIC_PER_USD);
});
