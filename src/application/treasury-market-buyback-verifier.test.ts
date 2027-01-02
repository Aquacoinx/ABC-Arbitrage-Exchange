import test from "node:test";
import assert from "node:assert/strict";
import { ABC_PONS_V4_MARKET as market } from "./abc-pons-v4-market.js";
import { createSettlementVerifier } from "./settlement-verifier.js";
import type { RpcTransport } from "./pons-v4-readonly-provider.js";

const TRANSFER = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
const SWAP = "0x40e9cecb9f5f1f1c5b9c97dec2917b7ee92e57ba5563708daca94dd84ad7112f";
const HOOK_FEE = "0xc532c43b3423e14ef72748f1c8291238829ca0af8ba9b67975ad1483485a4b4d";
const wallet = market.marketBuybackWallet;
const hash = "0x" + "ab".repeat(32);
const data = "0x12345678";
const timestamp = BigInt(Math.floor(Date.now() / 1000));
const word = (n: bigint) => n.toString(16).padStart(64, "0");
const signed = (n: bigint) => word(n < 0n ? (1n << 256n) + n : n);
const addrTopic = (address: string) => "0x" + address.slice(2).toLowerCase().padStart(64, "0");
const transfer = (token: string, from: string, to: string, amount: bigint, index: number) => ({
  address: token, topics: [TRANSFER, addrTopic(from), addrTopic(to)],
  data: "0x" + word(amount), logIndex: "0x" + index.toString(16),
});
const hookCurrency = market.quoteAssetAddress.slice(2).toLowerCase().padStart(64, "0");
function fixture(overrides: { from?: string; to?: string; input?: string; spend?: bigint; received?: bigint } = {}) {
  const receipt = {
    transactionHash: hash, status: "0x1", from: overrides.from ?? wallet,
    blockNumber: "0x10", transactionIndex: "0x1", gasUsed: "0x5208",
    effectiveGasPrice: "0x1312d00",
    logs: [
      { address: market.poolManagerAddress, topics: [SWAP, market.poolId],
        data: "0x" + [signed(overrides.received ?? 1_000n), signed(-(overrides.spend ?? 100n)), word(1n), word(1n), word(0n), word(0n)].join(""),
        logIndex: "0x1" },
      { address: market.hookAddress, topics: [HOOK_FEE, market.poolId],
        data: "0x" + [hookCurrency, word(1n), word(2n)].join(""), logIndex: "0x2" },
      transfer(market.tokenAddress, market.universalRouterAddress, wallet, overrides.received ?? 1_000n, 3),
      transfer(market.quoteAssetAddress, wallet, market.universalRouterAddress, overrides.spend ?? 100n, 4),
    ],
  };
  const transaction = {
    hash, from: overrides.from ?? wallet,
    to: overrides.to ?? market.universalRouterAddress,
    input: overrides.input ?? data, value: "0x0", gasPrice: "0x1312d00",
  };
  const rpc: RpcTransport = async (method, params) => {
    if (method === "eth_chainId") return "0x1237";
    if (method === "eth_getTransactionReceipt") return receipt;
    if (method === "eth_getTransactionByHash") return transaction;
    if (method === "eth_getBlockByNumber") {
      const tag = params[0];
      if (tag === "finalized" || tag === "safe") return { number: "0x20", timestamp: "0x" + (timestamp + 20n).toString(16) };
      return { number: "0x10", timestamp: "0x" + timestamp.toString(16) };
    }
    if (method === "eth_call") {
      const call = params[0] as { to: string; data: string };
      if (call.data === "0x313ce567") return "0x" + word(8n);
      if (call.data === "0xfeaf968c") {
        return "0x" + [word(1n), word(call.to.toLowerCase() === market.ethUsdFeedAddress.toLowerCase() ? 157_650_558_944n : 99_999_000n), word(timestamp), word(timestamp), word(1n)].join("");
      }
    }
    return null;
  };
  return rpc;
}

test("verifies finalized USDG-to-ABC buyback to the dedicated Treasury executor", async () => {
  const verified = await createSettlementVerifier(fixture()).verifyTreasuryMarketBuyback({
    executorWallet: wallet, maximumUsdGSpendAtomic: 120n,
    minimumAbcOutputAtomic: 900n, expectedTransactionData: data,
    transactionHash: hash,
  });
  assert.equal(verified.actualUsdGSpentAtomic, 100n);
  assert.equal(verified.actualAbcReceivedAtomic, 1_000n);
  assert.equal(verified.swapLogIndex, 1);
  assert.equal(verified.abcTransferLogIndex, 3);
  assert.equal(verified.usdGTransferLogIndices[0], 4);
  assert.ok(verified.executionCostUsdGAtomic > 0n);
});

test("rejects wrong executor, wrong router, changed calldata, overspend and insufficient ABC output", async () => {
  const cases = [
    { from: "0x00000000000000000000000000000000000000ab" },
    { to: market.poolManagerAddress },
    { input: "0x87654321" },
    { spend: 121n },
    { received: 899n },
  ];
  for (const overrides of cases) {
    await assert.rejects(createSettlementVerifier(fixture(overrides)).verifyTreasuryMarketBuyback({
      executorWallet: wallet, maximumUsdGSpendAtomic: 120n,
      minimumAbcOutputAtomic: 900n, expectedTransactionData: data,
      transactionHash: hash,
    }));
  }
});
