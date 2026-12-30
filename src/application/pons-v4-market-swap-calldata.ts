import { ABC_PONS_V4_MARKET as market } from "./abc-pons-v4-market.js";

const WORD_BYTES = 32;
const EXECUTE_SELECTOR = "3593564c";
const V4_SWAP_COMMAND = "10";
const V4_ACTIONS = "060c0f"; // SWAP_EXACT_IN_SINGLE, SETTLE_ALL, TAKE_ALL

function word(value: bigint): string {
  if (value < 0n) value = (1n << 256n) + value;
  if (value < 0n || value >= (1n << 256n)) throw new Error("ABI_UINT256_OUT_OF_RANGE");
  return value.toString(16).padStart(64, "0");
}
function addressWord(value: string): string {
  if (!/^0x[0-9a-f]{40}$/i.test(value)) throw new Error("INVALID_ABI_ADDRESS");
  return value.slice(2).toLowerCase().padStart(64, "0");
}
function encodeBytes(hex: string): string {
  if (!/^0x(?:[0-9a-f]{2})*$/i.test(hex)) throw new Error("INVALID_ABI_BYTES");
  const length = (hex.length - 2) / 2;
  const raw = hex.slice(2).toLowerCase();
  return word(BigInt(length)) + raw.padEnd(Math.ceil(length / WORD_BYTES) * WORD_BYTES * 2, "0");
}
function encodeBytesArray(values: string[]): string {
  const tails = values.map(encodeBytes);
  let offset = values.length * WORD_BYTES;
  const offsets = tails.map((tail) => {
    const current = word(BigInt(offset));
    offset += tail.length / 2;
    return current;
  });
  return word(BigInt(values.length)) + offsets.join("") + tails.join("");
}
function encodeDynamicBytesAndArray(bytes: string, array: string[]): string {
  const first = encodeBytes(bytes);
  const second = encodeBytesArray(array);
  return word(64n) + word(BigInt(64 + first.length / 2)) + first + second;
}

export type AbcSwapSide = "BUY" | "SELL";

/** Builds a wallet-submitted Pons v4 exact-input swap. It never signs or broadcasts. */
export function encodeAbcMarketSwapCalldata(input: {
  side: AbcSwapSide;
  amountInAtomic: bigint;
  minimumOutputAtomic: bigint;
  deadlineSeconds: bigint;
}): { to: string; data: string; value: "0x0" } {
  const { side, amountInAtomic, minimumOutputAtomic, deadlineSeconds } = input;
  if ((side !== "BUY" && side !== "SELL") ||
      amountInAtomic <= 0n || amountInAtomic >= (1n << 128n) ||
      minimumOutputAtomic <= 0n || minimumOutputAtomic >= (1n << 128n) ||
      deadlineSeconds <= 0n) throw new Error("INVALID_ABC_MARKET_SWAP_TERMS");

  // Pool currency0 is ABC; currency1 is USDG.
  const zeroForOne = side === "SELL"; // ABC -> USDG; BUY is USDG -> ABC.
  const inputCurrency = zeroForOne ? market.currency0 : market.currency1;
  const outputCurrency = zeroForOne ? market.currency1 : market.currency0;
  const tuple = [
    addressWord(market.currency0), addressWord(market.currency1),
    word(BigInt(market.fee)), word(BigInt(market.tickSpacing)),
    addressWord(market.hookAddress), word(zeroForOne ? 1n : 0n),
    word(amountInAtomic), word(minimumOutputAtomic), word(0n),
    word(10n * 32n),
  ].join("") + encodeBytes(market.hookData);
  const exactInputSingle = word(32n) + tuple;
  const settleAll = addressWord(inputCurrency) + word(amountInAtomic);
  const takeAll = addressWord(outputCurrency) + word(minimumOutputAtomic);
  const v4SwapInput = encodeDynamicBytesAndArray("0x" + V4_ACTIONS, [
    "0x" + exactInputSingle, "0x" + settleAll, "0x" + takeAll,
  ]);
  const commandsEncoded = encodeBytes("0x" + V4_SWAP_COMMAND);
  const inputsEncoded = encodeBytesArray(["0x" + v4SwapInput]);
  const head = word(96n) + word(BigInt(96 + commandsEncoded.length / 2)) + word(deadlineSeconds);
  return {
    to: market.universalRouterAddress,
    data: "0x" + EXECUTE_SELECTOR + head + commandsEncoded + inputsEncoded,
    value: "0x0",
  };
}
