import test from "node:test";
import assert from "node:assert/strict";
import {
  MAX_DYNAMIC_WAIT_MS,
  MIN_DYNAMIC_WAIT_MS,
  calculateDynamicQuoteTerms,
  returnBpsForWait,
} from "./dynamic-quote.js";

test("return schedule starts at 2% and reaches 5% at 24 hours", () => {
  assert.equal(returnBpsForWait(MIN_DYNAMIC_WAIT_MS), 200n);
  assert.equal(returnBpsForWait(MAX_DYNAMIC_WAIT_MS), 500n);
  assert.ok(returnBpsForWait(12 * 60 * 60 * 1_000) > 200n);
  assert.ok(returnBpsForWait(12 * 60 * 60 * 1_000) < 500n);
});

test("queue pressure can extend the estimate and increases the quoted return", () => {
  const terms = calculateDynamicQuoteTerms({
    principalUsdGAtomic: 100_000_000n,
    executionCostsUsdGAtomic: 100_000n,
    availableBuybackReserveUsdGAtomic: 1_000_000_000n,
    selectedWaitMs: MIN_DYNAMIC_WAIT_MS,
    queuedAheadCount: 4,
    completedCyclesPerHour: 2,
  });
  assert.equal(terms.estimatedQueueDelayMs, 2 * 60 * 60 * 1_000);
  assert.equal(terms.estimatedSettlementWaitMs, 2 * 60 * 60 * 1_000);
  assert.ok(terms.returnBps! > 200n);
  assert.equal(terms.available, true);
});

test("Treasury reserve is a hard availability gate, never a projected balance", () => {
  const terms = calculateDynamicQuoteTerms({
    principalUsdGAtomic: 100_000_000n,
    executionCostsUsdGAtomic: 0n,
    availableBuybackReserveUsdGAtomic: 1_000_000n,
    selectedWaitMs: MIN_DYNAMIC_WAIT_MS,
    queuedAheadCount: 0,
    completedCyclesPerHour: 1,
  });
  assert.equal(terms.available, false);
  assert.equal(terms.reason, "INSUFFICIENT_TREASURY_RESERVE");
  assert.equal(terms.treasuryCapacityCycles, 0n);
});

test("queue cannot advertise a made-up wait when throughput is unknown", () => {
  const terms = calculateDynamicQuoteTerms({
    principalUsdGAtomic: 100_000_000n,
    executionCostsUsdGAtomic: 0n,
    availableBuybackReserveUsdGAtomic: 1_000_000_000n,
    selectedWaitMs: MIN_DYNAMIC_WAIT_MS,
    queuedAheadCount: 3,
    completedCyclesPerHour: 0,
  });
  assert.equal(terms.available, false);
  assert.equal(terms.reason, "QUEUE_ESTIMATE_UNAVAILABLE");
  assert.equal(terms.estimatedSettlementWaitMs, null);
});

test("quote cannot promise a settlement window longer than 24 hours", () => {
  const terms = calculateDynamicQuoteTerms({
    principalUsdGAtomic: 100_000_000n,
    executionCostsUsdGAtomic: 0n,
    availableBuybackReserveUsdGAtomic: 1_000_000_000n,
    selectedWaitMs: MAX_DYNAMIC_WAIT_MS,
    queuedAheadCount: 25,
    completedCyclesPerHour: 1,
  });
  assert.equal(terms.available, false);
  assert.equal(terms.reason, "WAIT_EXCEEDS_24_HOURS");
  assert.throws(() => returnBpsForWait(MAX_DYNAMIC_WAIT_MS + 1), /1_AND_24_HOURS/);
});


test("selected wait bands constrain queue estimates without silently changing bands", () => {
  const inside = calculateDynamicQuoteTerms({
    principalUsdGAtomic: 100_000_000n,
    executionCostsUsdGAtomic: 100_000n,
    availableBuybackReserveUsdGAtomic: 1_000_000_000n,
    selectedWaitMs: 6 * 60 * 60 * 1_000,
    selectedWaitBand: "6_12_HOURS",
    queuedAheadCount: 9,
    completedCyclesPerHour: 1,
  });
  assert.equal(inside.estimatedSettlementWaitMs, 9 * 60 * 60 * 1_000);
  assert.equal(inside.available, true);

  const outside = calculateDynamicQuoteTerms({
    principalUsdGAtomic: 100_000_000n,
    executionCostsUsdGAtomic: 100_000n,
    availableBuybackReserveUsdGAtomic: 1_000_000_000n,
    selectedWaitMs: MIN_DYNAMIC_WAIT_MS,
    selectedWaitBand: "1_6_HOURS",
    queuedAheadCount: 7,
    completedCyclesPerHour: 1,
  });
  assert.equal(outside.available, false);
  assert.equal(outside.reason, "QUEUE_DELAY_EXCEEDS_SELECTED_WAIT_BAND");
});

test("wait-band boundaries match the published 2.00%, 2.65%, 3.43%, 4.22% and 5.00% schedule", () => {
  assert.equal(returnBpsForWait(1 * 60 * 60 * 1_000), 200n);
  assert.equal(returnBpsForWait(6 * 60 * 60 * 1_000), 265n);
  assert.equal(returnBpsForWait(12 * 60 * 60 * 1_000), 343n);
  assert.equal(returnBpsForWait(18 * 60 * 60 * 1_000), 422n);
  assert.equal(returnBpsForWait(24 * 60 * 60 * 1_000), 500n);
});

test("buyback reserve includes the full payout plus execution-cost reserve", () => {
  const terms = calculateDynamicQuoteTerms({
    principalUsdGAtomic: 100_000_000n,
    executionCostsUsdGAtomic: 100_000n,
    availableBuybackReserveUsdGAtomic: 200_000_000n,
    selectedWaitMs: 6 * 60 * 60 * 1_000,
    selectedWaitBand: "6_12_HOURS",
    queuedAheadCount: 0,
    completedCyclesPerHour: 1,
  });
  assert.equal(terms.returnBps, 265n);
  assert.equal(terms.additionalReturnUsdGAtomic, 2_650_000n);
  assert.equal(terms.totalPayoutUsdGAtomic, 102_650_000n);
  assert.equal(terms.requiredBuybackReserveUsdGAtomic, 102_750_000n);
  assert.equal(terms.available, true);
});
