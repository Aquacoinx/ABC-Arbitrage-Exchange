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
function bytesLength(hex: string): number {
  if (!/^0x(?:[0-9a-f]{2})*$/i.test(hex)) throw new Error("INVALID_ABI_BYTES");
  return (hex.length - 2) / 2;
}
function encodeBytes(hex: string): string {
  const length = bytesLength(hex);
  const raw = hex.slice(2).toLowerCase();
  const padded = raw.padEnd(Math.ceil(length / WORD_BYTES) * WORD_BYTES * 2, "0");
  return word(BigInt(length)) + padded;
}
function encodeBytesArray(values: string[]): string {
  const tails = values.map(encodeBytes);
  const headSize = values.length * WORD_BYTES;
  let offset = headSize;
  const offsets: string[] = [];
  for (const tail of tails) {
    offsets.push(word(BigInt(offset)));
    offset += tail.length / 2;
  }
  return word(BigInt(values.length)) + offsets.join("") + tails.join("");
}
function encodeDynamicBytesAndArray(bytes: string, array: string[]): string {
  const first = encodeBytes(bytes);
  const second = encodeBytesArray(array);
  return word(64n) + word(BigInt(64 + first.length / 2)) + first + second;
}
function encodeExactInputSingle(
  amountIn: bigint,
  minimumOutput: bigint,
): string {
  const tickSpacing = BigInt(market.tickSpacing);
  const tupleHead = [
    addressWord(market.currency0),
    addressWord(market.currency1),
    word(BigInt(market.fee)),
    word(tickSpacing),
    addressWord(market.hookAddress),
    word(0n), // zeroForOne=false: USDG (currency1) -> ABC (currency0)
    word(amountIn),
    word(minimumOutput),
    word(0n), // price limit disabled; amountOutMinimum and TAKE_ALL enforce the quoted floor
    word(10n * 32n), // offset to hookData
  ].join("");
  const tuple = tupleHead + encodeBytes(market.hookData);
  // abi.encode(ExactInputSingleParams) is a single dynamic tuple argument.
  return word(32n) + tuple;
}

/**
 * Encodes Universal Router 2.1.2 V4_SWAP calldata for a USDG -> ABC exact-input
 * purchase. Permit2 must already have an unexpired allowance for the router.
 * Both the swap action and TAKE_ALL enforce the quoted minimum ABC output.
 */
export function encodeAbcPurchaseCalldata(input: {
  amountInUsdGAtomic: bigint;
  minimumAbcOutputAtomic: bigint;
  deadlineSeconds: bigint;
}): { to: string; data: string; value: "0x0" } {
  const { amountInUsdGAtomic, minimumAbcOutputAtomic, deadlineSeconds } = input;
  if (amountInUsdGAtomic <= 0n || amountInUsdGAtomic >= (1n << 128n) ||
      minimumAbcOutputAtomic <= 0n || minimumAbcOutputAtomic >= (1n << 128n) ||
      deadlineSeconds <= 0n) throw new Error("INVALID_ABC_PURCHASE_TERMS");

  const swapParam = encodeExactInputSingle(amountInUsdGAtomic, minimumAbcOutputAtomic);
  const settleAllParam = addressWord(market.currency1) + word(amountInUsdGAtomic);
  const takeAllParam = addressWord(market.currency0) + word(minimumAbcOutputAtomic);
  const v4SwapInput = encodeDynamicBytesAndArray("0x" + V4_ACTIONS, [
    "0x" + swapParam,
    "0x" + settleAllParam,
    "0x" + takeAllParam,
  ]);

  const commands = "0x" + V4_SWAP_COMMAND;
  const commandsEncoded = encodeBytes(commands);
  const inputsEncoded = encodeBytesArray(["0x" + v4SwapInput]);
  const head = word(96n) +
    word(BigInt(96 + commandsEncoded.length / 2)) +
    word(deadlineSeconds);
  return {
    to: market.universalRouterAddress,
    data: "0x" + EXECUTE_SELECTOR + head + commandsEncoded + inputsEncoded,
    value: "0x0",
  };
}


export function encodeAbcReturnTransferCalldata(amountAbcAtomic: bigint): {
  to: string; data: string; value: "0x0";
} {
  if (amountAbcAtomic <= 0n || amountAbcAtomic >= (1n << 256n)) {
    throw new Error("INVALID_ABC_RETURN_AMOUNT");
  }
  return {
    to: market.tokenAddress,
    data: "0xa9059cbb" + addressWord(market.centralWallet) + word(amountAbcAtomic),
    value: "0x0",
  };
}
