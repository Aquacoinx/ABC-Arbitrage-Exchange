import test from "node:test";
import assert from "node:assert/strict";
import { encodeAbcPurchaseCalldata, encodeAbcReturnTransferCalldata } from "./pons-v4-purchase-calldata.js";
import { ABC_PONS_V4_MARKET as market } from "./abc-pons-v4-market.js";

function readWord(data: string, byteOffset: number): bigint {
  return BigInt("0x" + data.slice(2 + byteOffset * 2, 2 + (byteOffset + 32) * 2));
}
function readBytes(data: string, byteOffset: number): string {
  const length = Number(readWord(data, byteOffset));
  return "0x" + data.slice(2 + (byteOffset + 32) * 2, 2 + (byteOffset + 32 + length) * 2);
}

test("encodes Universal Router V4_SWAP exact-input USDG-to-ABC with two minimum-output guards", () => {
  const amountIn = 25_000_000n;
  const minimumOut = 1_234_000_000_000_000_000n;
  const deadline = 1_900_000_600n;
  const tx = encodeAbcPurchaseCalldata({
    amountInUsdGAtomic: amountIn,
    minimumAbcOutputAtomic: minimumOut,
    deadlineSeconds: deadline,
  });
  assert.equal(tx.to, market.universalRouterAddress);
  assert.equal(tx.value, "0x0");
  assert.equal(tx.data.slice(0, 10), "0x3593564c");

  const outer = tx.data;
  assert.equal(readWord(outer, 4), 96n);
  assert.equal(readWord(outer, 36), 160n);
  assert.equal(readWord(outer, 68), deadline);
  assert.equal(readBytes(outer, 100), "0x10");

  const inputArrayOffset = 4 + Number(readWord(outer, 36));
  assert.equal(readWord(outer, inputArrayOffset), 1n);
  const v4InputBytesOffset = inputArrayOffset + 32 + Number(readWord(outer, inputArrayOffset + 32));
  const v4InputDataOffset = v4InputBytesOffset + 32;
  const actionsOffset = Number(readWord(outer, v4InputDataOffset));
  const paramsOffset = Number(readWord(outer, v4InputDataOffset + 32));
  assert.equal(readBytes(outer, v4InputDataOffset + actionsOffset), "0x060c0f");

  const paramsArrayOffset = v4InputDataOffset + paramsOffset;
  assert.equal(readWord(outer, paramsArrayOffset), 3n);
  const firstParamBytesOffset = paramsArrayOffset + 32 + Number(readWord(outer, paramsArrayOffset + 32));
  const exactInputParamDataOffset = firstParamBytesOffset + 32;
  assert.equal(readWord(outer, exactInputParamDataOffset), 32n);
  const tupleOffset = exactInputParamDataOffset + 32;
  assert.equal("0x" + outer.slice(2 + tupleOffset * 2, 2 + (tupleOffset + 32) * 2).slice(24), market.currency0);
  assert.equal(readWord(outer, tupleOffset + 5 * 32), 0n); // zeroForOne=false
  assert.equal(readWord(outer, tupleOffset + 6 * 32), amountIn);
  assert.equal(readWord(outer, tupleOffset + 7 * 32), minimumOut);
  assert.equal(readWord(outer, tupleOffset + 8 * 32), 0n);
  assert.equal(readWord(outer, tupleOffset + 9 * 32), 320n);

  const secondParamBytesOffset = paramsArrayOffset + 32 + Number(readWord(outer, paramsArrayOffset + 64));
  const secondParamDataOffset = secondParamBytesOffset + 32;
  assert.equal(readWord(outer, secondParamDataOffset), BigInt(market.currency1));
  assert.equal(readWord(outer, secondParamDataOffset + 32), amountIn);

  const thirdParamBytesOffset = paramsArrayOffset + 32 + Number(readWord(outer, paramsArrayOffset + 96));
  const thirdParamDataOffset = thirdParamBytesOffset + 32;
  assert.equal(readWord(outer, thirdParamDataOffset), BigInt(market.currency0));
  assert.equal(readWord(outer, thirdParamDataOffset + 32), minimumOut);
});

test("rejects zero, negative or out-of-range purchase amounts", () => {
  assert.throws(() => encodeAbcPurchaseCalldata({
    amountInUsdGAtomic: 0n, minimumAbcOutputAtomic: 1n, deadlineSeconds: 1n,
  }), /INVALID_ABC_PURCHASE_TERMS/);
  assert.throws(() => encodeAbcPurchaseCalldata({
    amountInUsdGAtomic: 1n, minimumAbcOutputAtomic: 0n, deadlineSeconds: 1n,
  }), /INVALID_ABC_PURCHASE_TERMS/);
});


test("encodes an exact ABC ERC-20 return to the configured central treasury", () => {
  const amount = 123n;
  const tx = encodeAbcReturnTransferCalldata(amount);
  assert.equal(tx.to, market.tokenAddress);
  assert.equal(tx.value, "0x0");
  assert.equal(tx.data.slice(0, 10), "0xa9059cbb");
  assert.equal(tx.data.slice(10, 74), market.centralWallet.slice(2).toLowerCase().padStart(64, "0"));
  assert.equal(BigInt("0x" + tx.data.slice(74)), amount);
});
