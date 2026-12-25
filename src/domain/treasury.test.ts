import test from "node:test";
import assert from "node:assert/strict";
import { ARBITRAGE_ALLOCATION_BPS } from "./fees.js";
import { availableBuybackUsdG, emptyTreasury, recordVerifiedReceipt, reserveBuyback } from "./treasury.js";

test("only actual verified project receipts fund reserves with exactly 80% allocated to arbitrage", () => {
  const t = recordVerifiedReceipt(emptyTreasury(), 100_000n);
  assert.equal(t.arbitrageAllocationBps, 8_000n);
  assert.equal(t.arbitrageAllocationBps, ARBITRAGE_ALLOCATION_BPS);
  assert.equal(t.totalCreatorFeesReceived, 100_000n);
  assert.equal(t.reserves.buyback, 80_000n);
  assert.equal(t.reserves.operations, 20_000n);
});

test("buyback reserve excludes committed obligations and cannot be overdrawn", () => {
  const t = recordVerifiedReceipt(emptyTreasury(), 100_000n);
  const r = reserveBuyback(t, 20_000n);
  assert.equal(availableBuybackUsdG(r), 60_000n);
  assert.throws(() => reserveBuyback(r, 70_000n));
});
