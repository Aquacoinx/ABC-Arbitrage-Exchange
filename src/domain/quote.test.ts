import test from "node:test";
import assert from "node:assert/strict";
import { issueQuote } from "./quote.js";
import { emptyTreasury, recordVerifiedReceipt } from "./treasury.js";

const policy = {
  minimumNetReturnBps: 200n, maximumNetReturnBps: 500n, maximumQuoteTtlMs: 60_000,
  walletLimit: { maxRolling24hUsdGAtomic: 100_000n },
};
const request = (id: string, wallet = "w1", purchaseCostUsdG = 10_000n) => ({
  id, wallet, purchaseCostUsdG, buybackProceedsUsdG: 10_400n, executionCostsUsdG: 50n,
  abcQuantityAtomic: 1_000n, now: 1_000, ttlMs: 30_000,
});
const fundedTreasury = () => {
  const receipt = recordVerifiedReceipt(emptyTreasury(), 100_000n);
  return { ...receipt, reserves: { ...receipt.reserves,
    buyback: 60_000n, tradingFloat: 10_000n, safety: 10_000n,
  } };
};

test("issues an expiring quote only when USDG is reserved and wallet allowance is reserved", () => {
  const r = issueQuote(fundedTreasury(), request("q1"), policy, []);
  assert.equal(r.quote.expiresAt, 31_000);
  assert.equal(r.quote.netReturnBps, 350n);
  assert.equal(r.treasury.reserves.committed, 10_400n);
  assert.equal(r.walletUsage.length, 1);
  assert.equal(r.walletUsage[0]?.amountUsdG, 10_000n);
  assert.equal(r.walletUsage[0]?.status, "RESERVED");
});

test("refuses unfunded quotes", () => {
  assert.throws(() => issueQuote(emptyTreasury(), request("q2", "w1", 10n), {
    ...policy, minimumNetReturnBps: 0n, maximumNetReturnBps: 1_000n,
  }, []));
});

test("quote issuance rejects a wallet trade that exceeds its rolling 24-hour allowance", () => {
  const previous = { id: "prior", wallet: "w1", acceptedAt: 500, amountUsdG: 95_000n, status: "COMPLETED" as const };
  assert.throws(() => issueQuote(fundedTreasury(), request("q3"), policy, [previous]), /Rolling 24-hour USDG wallet limit exceeded/);
});
