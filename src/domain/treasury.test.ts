import test from "node:test";
import assert from "node:assert/strict";
import { allocate, availableBuybackUsdG, emptyTreasury, recordVerifiedReceipt, reserveBuyback } from "./treasury.js";

test("only actual verified project receipts fund reserves using the 80% arbitrage allocation", () => {
  const t = recordVerifiedReceipt(emptyTreasury(), 100_000n);
  assert.equal(t.totalCreatorFeesReceived, 100_000n);
  assert.equal(t.reserves.buyback, 80_000n);
  assert.equal(t.reserves.operations, 20_000n);
});

test("the arbitrage allocation can later be reduced to 50% without changing fee revenue", () => {
  const t = recordVerifiedReceipt(emptyTreasury(), 100_000n, 5_000n);
  assert.equal(t.totalCreatorFeesReceived, 100_000n);
  assert.equal(t.reserves.buyback, 50_000n);
  assert.equal(t.reserves.operations, 50_000n);
});

test("buyback reserve excludes committed obligations and cannot be overdrawn", () => {
  const received = recordVerifiedReceipt(emptyTreasury(), 100_000n);
  const t = allocate(received, { buyback: 70_000n, tradingFloat: 10_000n, safety: 10_000n, operations: 10_000n });
  const r = reserveBuyback(t, 20_000n);
  assert.equal(availableBuybackUsdG(r), 50_000n);
  assert.throws(() => reserveBuyback(r, 60_000n));
});
