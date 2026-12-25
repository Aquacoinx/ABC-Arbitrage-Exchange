import test from "node:test";
import assert from "node:assert/strict";
import { assertNotPreviouslySettled, validateSettlement } from "./settlement.js";

test("accepts only finalized settlement evidence", () => {
  assert.doesNotThrow(() => validateSettlement({
    tradeId: "trade-1", wallet: "wallet-1", abcReceivedAtomic: 100n, usdgPaidAtomic: 10n,
    transactionHash: "0xabc", confirmed: true, finalized: true,
  }));
});
test("rejects unfinalized settlement and duplicate trade IDs", () => {
  assert.throws(() => validateSettlement({
    tradeId: "trade-1", wallet: "wallet-1", abcReceivedAtomic: 100n, usdgPaidAtomic: 10n,
    transactionHash: "0xabc", confirmed: true, finalized: false,
  }));
  assert.throws(() => assertNotPreviouslySettled("trade-1", new Set(["trade-1"])));
});
