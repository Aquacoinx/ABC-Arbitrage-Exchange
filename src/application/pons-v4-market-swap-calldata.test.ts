import test from "node:test";
import assert from "node:assert/strict";
import { encodeAbcMarketSwapCalldata } from "./pons-v4-market-swap-calldata.js";
import { ABC_PONS_V4_MARKET as market } from "./abc-pons-v4-market.js";

function word(data: string, offset: number): bigint {
  return BigInt("0x" + data.slice(2 + offset * 2, 2 + (offset + 32) * 2));
}
function bytes(data: string, offset: number): string {
  const length = Number(word(data, offset));
  return "0x" + data.slice(2 + (offset + 32) * 2, 2 + (offset + 32 + length) * 2);
}

for (const side of ["BUY", "SELL"] as const) {
  test("encodes Pons v4 exact-input " + side + " with direction, settle and take currencies", () => {
    const amount = 1_000_000n;
    const minimum = 123n;
    const deadline = 1_900_000_600n;
    const tx = encodeAbcMarketSwapCalldata({
      side, amountInAtomic: amount, minimumOutputAtomic: minimum, deadlineSeconds: deadline,
    });
    assert.equal(tx.to, market.universalRouterAddress);
    assert.equal(tx.value, "0x0");
    assert.equal(tx.data.slice(0, 10), "0x3593564c");
    assert.equal(word(tx.data, 4), 96n);
    assert.equal(word(tx.data, 36), 160n);
    assert.equal(word(tx.data, 68), deadline);
    assert.equal(bytes(tx.data, 100), "0x10");
    const arrayOffset = 4 + Number(word(tx.data, 36));
    const firstBytesOffset = arrayOffset + 32 + Number(word(tx.data, arrayOffset + 32));
    const payloadOffset = firstBytesOffset + 32;
    const paramsArrayOffset = payloadOffset + Number(word(tx.data, payloadOffset + 32));
    const firstParamOffset = paramsArrayOffset + 32 + Number(word(tx.data, paramsArrayOffset + 32));
    const tupleOffset = firstParamOffset + 32 + 32;
    assert.equal(word(tx.data, tupleOffset + 5 * 32), side === "SELL" ? 1n : 0n);
    assert.equal(word(tx.data, tupleOffset + 6 * 32), amount);
    assert.equal(word(tx.data, tupleOffset + 7 * 32), minimum);
    assert.equal(word(tx.data, tupleOffset + 9 * 32), 320n);
    assert.equal(bytes(tx.data, tupleOffset + 320), market.hookData.toLowerCase());
    const secondParamOffset = paramsArrayOffset + 32 + Number(word(tx.data, paramsArrayOffset + 64)) + 32;
    const thirdParamOffset = paramsArrayOffset + 32 + Number(word(tx.data, paramsArrayOffset + 96)) + 32;
    const inputCurrency = side === "SELL" ? market.currency0 : market.currency1;
    const outputCurrency = side === "SELL" ? market.currency1 : market.currency0;
    assert.equal("0x" + tx.data.slice(2 + secondParamOffset * 2, 2 + (secondParamOffset + 32) * 2).slice(24), inputCurrency);
    assert.equal(word(tx.data, secondParamOffset + 32), amount);
    assert.equal("0x" + tx.data.slice(2 + thirdParamOffset * 2, 2 + (thirdParamOffset + 32) * 2).slice(24), outputCurrency);
    assert.equal(word(tx.data, thirdParamOffset + 32), minimum);
  });
}

test("rejects invalid Pons market swap amounts and direction", () => {
  assert.throws(() => encodeAbcMarketSwapCalldata({
    side: "BUY", amountInAtomic: 0n, minimumOutputAtomic: 1n, deadlineSeconds: 1n,
  }), /INVALID_ABC_MARKET_SWAP_TERMS/);
});
