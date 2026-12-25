import test from "node:test";
import assert from "node:assert/strict";
import { assessBuybackRisk } from "./risk.js";
import { emptyTreasury, recordVerifiedReceipt } from "./treasury.js";

test("requires funded buyback and safety reserves before accepting an opportunity", () => {
  const funded = recordVerifiedReceipt(emptyTreasury(), 100_000n);
  const treasury = { ...funded, reserves: { ...funded.reserves,
    buyback: 60_000n, tradingFloat: 10_000n, safety: 10_000n,
  } };
  const result = assessBuybackRisk(treasury, {
    purchaseCostUsdG: 10_000n, buybackProceedsUsdG: 10_400n, executionCostsUsdG: 50n, quoteExpiresAt: 5_000,
  }, {
    maxSingleBuybackUsdG: 20_000n, minimumSafetyReserveUsdG: 5_000n,
    minimumNetReturnBps: 200n, maximumNetReturnBps: 500n,
  }, 1_000);
  assert.deepEqual(result, { accepted: true, netReturnBps: 350n });
});
test("rejects buybacks exceeding available reserve", () => {
  const result = assessBuybackRisk(emptyTreasury(), {
    purchaseCostUsdG: 10_000n, buybackProceedsUsdG: 10_400n, executionCostsUsdG: 50n, quoteExpiresAt: 5_000,
  }, {
    maxSingleBuybackUsdG: 20_000n, minimumSafetyReserveUsdG: 0n,
    minimumNetReturnBps: 200n, maximumNetReturnBps: 500n,
  }, 1_000);
  assert.equal(result.accepted, false);
});
