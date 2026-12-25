import test from "node:test";
import assert from "node:assert/strict";
import { evaluateOpportunity } from "./profitability.js";

test("accepts a net return inside the 2–5% target band", () => {
  const result = evaluateOpportunity({
    purchaseCostUsdG: 100_000n,
    buybackProceedsUsdG: 104_000n,
    executionCostsUsdG: 500n,
    quoteExpiresAt: 10_000,
  }, 1_000);
  assert.deepEqual(result, { eligible: true, netReturnBps: 350n });
});

test("rejects expired quotes and below-minimum net returns", () => {
  assert.equal(evaluateOpportunity({
    purchaseCostUsdG: 100n, buybackProceedsUsdG: 103n, executionCostsUsdG: 2n, quoteExpiresAt: 10,
  }, 10).eligible, false);
  assert.equal(evaluateOpportunity({
    purchaseCostUsdG: 100_000n, buybackProceedsUsdG: 102_000n, executionCostsUsdG: 1n, quoteExpiresAt: 10_000,
  }, 1_000).eligible, false);
});
