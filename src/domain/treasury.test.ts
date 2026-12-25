import test from "node:test";
import assert from "node:assert/strict";
import { allocate, availableBuybackUsdG, commitBuyback, emptyTreasury, recordVerifiedReceipt } from "./treasury.js";

test("only verified receipts can be added and reserves cannot exceed them", () => {
  const funded = recordVerifiedReceipt(emptyTreasury(), 1_000n);
  const allocated = allocate(funded, { buyback: 600n, tradingFloat: 200n, safety: 100n, operations: 100n });
  assert.equal(availableBuybackUsdG(allocated), 600n);
  assert.throws(() => allocate(allocated, { buyback: 1n, tradingFloat: 0n, safety: 0n, operations: 0n }));
});

test("buyback commitments cannot exceed uncommitted buyback reserve", () => {
  const funded = recordVerifiedReceipt(emptyTreasury(), 1_000n);
  const allocated = allocate(funded, { buyback: 700n, tradingFloat: 100n, safety: 100n, operations: 100n });
  const committed = commitBuyback(allocated, 400n);
  assert.equal(availableBuybackUsdG(committed), 300n);
  assert.throws(() => commitBuyback(committed, 301n));
});
