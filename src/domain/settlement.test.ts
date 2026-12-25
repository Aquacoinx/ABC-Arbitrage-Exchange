import test from "node:test";
import assert from "node:assert/strict";
import { assertNotPreviouslySettled, validateSettlement, validateSettlementAgainstQuote } from "./settlement.js";

const expected = {
  tradeId: "trade-1", projectWallet: "0x00000000000000000000000000000000000000ab",
  usdgPaidAtomic: 10n, abcReceivedAtomic: 100n,
};
const evidence = {
  tradeId: "trade-1", wallet: "0x00000000000000000000000000000000000000AB",
  abcReceivedAtomic: 100n, usdgPaidAtomic: 10n,
  transactionHash: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", confirmed: true, finalized: true,
};

test("accepts only finalized settlement evidence", () => {
  assert.doesNotThrow(() => validateSettlement(evidence));
  assert.doesNotThrow(() => validateSettlementAgainstQuote(evidence, expected));
});

test("rejects settlement amounts or recipient that differ from the quote", () => {
  assert.throws(() => validateSettlementAgainstQuote({ ...evidence, usdgPaidAtomic: 9n }, expected), /USDG payment/);
  assert.throws(() => validateSettlementAgainstQuote({ ...evidence, abcReceivedAtomic: 99n }, expected), /ABC receipt/);
  assert.throws(() => validateSettlementAgainstQuote({ ...evidence, wallet: "0x00000000000000000000000000000000000000ac" }, expected), /project wallet/);
});

test("rejects unfinalized settlement and duplicate trade IDs", () => {
  assert.throws(() => validateSettlement({ ...evidence, finalized: false }));
  assert.throws(() => assertNotPreviouslySettled("trade-1", new Set(["trade-1"])));
});

test("rejects malformed EVM wallet and transaction hash fixture data", () => {
  assert.throws(() => validateSettlement({ ...evidence, wallet: "0x1234" }), /valid EVM wallet/);
  assert.throws(() => validateSettlement({ ...evidence, transactionHash: "0xabc" }), /valid EVM settlement transaction hash/);
  assert.throws(() => validateSettlementAgainstQuote(evidence, {
    ...expected, projectWallet: "not-an-address",
  }), /project wallet/);
});
