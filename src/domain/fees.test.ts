import test from "node:test";
import assert from "node:assert/strict";
import { validateCreatorFeeReceipt } from "./fees.js";

const valid = {
  receiptId: "receipt-1",
  tradeId: "trade-1",
  asset: "USDG" as const,
  amountAtomic: 3_000_000n,
  feeBps: 300 as const,
  recipient: "ABC_PROJECT" as const,
  verifiedOnChain: true,
  receivedAt: "2026-12-25T00:00:00.000Z",
};

test("accepts a verified 3% USDG ABC project fee receipt", () => {
  assert.doesNotThrow(() => validateCreatorFeeReceipt(valid));
});

test("rejects unverified receipts", () => {
  assert.throws(() => validateCreatorFeeReceipt({ ...valid, verifiedOnChain: false }));
});

test("rejects non-USDG settlement", () => {
  assert.throws(() => validateCreatorFeeReceipt({ ...valid, asset: "ABC" as unknown as "USDG" }));
});
