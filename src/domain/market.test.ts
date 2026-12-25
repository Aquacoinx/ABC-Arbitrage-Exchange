import test from "node:test";
import assert from "node:assert/strict";
import { validateMarketEvidence } from "./market.js";

const evidence = {
  tokenAddress: "abc-token",
  poolAddress: "abc-usdg-pool",
  observedAt: 1_000,
  quoteExpiresAt: 5_000,
  inputUsdG: 100_000n,
  expectedOutputAtomic: 1_000_000n,
  minimumOutputAtomic: 990_000n,
  priceImpactBps: 50n,
  availableDepthUsdG: 1_000_000n,
  poolIdentityVerified: true,
  quoteSource: "PONS_FAMILY" as const,
};
const policy = { maxAgeMs: 2_000, maxPriceImpactBps: 100n, minimumDepthMultipleBps: 10_000n };

test("accepts fresh verified PonsFamily evidence with sufficient depth", () => {
  assert.deepEqual(validateMarketEvidence(evidence, policy, 2_000), { accepted: true });
});
test("fails closed while token or pool identity is pending", () => {
  assert.equal(validateMarketEvidence({ ...evidence, tokenAddress: null }, policy, 2_000).accepted, false);
});
test("rejects stale quotes and inadequate depth", () => {
  assert.equal(validateMarketEvidence(evidence, policy, 4_000).accepted, false);
  assert.equal(validateMarketEvidence({ ...evidence, availableDepthUsdG: 1n }, policy, 2_000).accepted, false);
});
