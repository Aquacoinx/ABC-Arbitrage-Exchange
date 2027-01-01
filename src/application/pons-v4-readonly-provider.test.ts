import test from "node:test";
import assert from "node:assert/strict";
import { ABC_PONS_V4_MARKET as market } from "./abc-pons-v4-market.js";
import { createPonsV4ReadOnlyProvider, encodeV4Quote, readAbcPoolSnapshot, type RpcTransport } from "./pons-v4-readonly-provider.js";

const word = (n: bigint) => n.toString(16).padStart(64, "0");
const addressWord = (address: string) => address.slice(2).toLowerCase().padStart(64, "0");
const slot0 = "0x" + word(1n << 96n) + word(0n) + word(0n) + word(0n);
const hookConfig = "0x" + [
  word(1n), word(1n), addressWord(market.tokenAddress), addressWord(market.quoteAssetAddress),
  addressWord(market.centralWallet), addressWord(market.centralWallet),
  word(200n), word(3000n), word(5000n), word(100n), word(300n), word(0n), word(157680000n),
].join("");
const now = BigInt(Math.floor(Date.now() / 1000));
const feedRound = (answer: bigint) => "0x" + [word(1n), word(answer), word(now), word(now), word(1n)].join("");
const abiString = (value: string) => {
  const hex = [...new TextEncoder().encode(value)].map((b) => b.toString(16).padStart(2, "0")).join("");
  return "0x" + word(32n) + word(BigInt(value.length)) + hex.padEnd(Math.ceil(hex.length / 64) * 64, "0");
};

test("encodes exact-input v4 quotes against the configured sorted pool key and hook", () => {
  const buy = encodeV4Quote(false, 1_000_000n);
  const sell = encodeV4Quote(true, 2_000_000n);
  assert.equal(buy.slice(0, 10), "0xaa9d21cb");
  assert.equal(buy.slice(10, 74), word(32n));
  const tuple = buy.slice(74);
  assert.equal(tuple.slice(0, 64), addressWord(market.currency0));
  assert.equal(tuple.slice(64, 128), addressWord(market.currency1));
  assert.equal(tuple.slice(128, 192), word(0n));
  assert.equal(tuple.slice(192, 256), word(200n));
  assert.equal(tuple.slice(256, 320), addressWord(market.hookAddress));
  assert.equal(tuple.slice(320, 384), word(0n));
  assert.equal(tuple.slice(384, 448), word(1_000_000n));
  assert.equal(tuple.slice(448, 512), word(256n));
  assert.equal(tuple.slice(512, 576), word(0n));
  assert.equal(sell.slice(74 + 320, 74 + 384), word(1n));
});

function fixture(overrides: Record<string, unknown> = {}) {
  const calls: { method: string; params: unknown[] }[] = [];
  const quoteOutputBps = BigInt(String(overrides.quoteOutputBps ?? "9700"));
  const rpc: RpcTransport = async (method, params) => {
    calls.push({ method, params });
    if (method === "eth_chainId") return "0x1237";
    if (method === "eth_getCode") return "0x6001600055";
    if (method === "eth_gasPrice") return "0x1312d00";
    if (method === "eth_blockNumber") return "0x100";
    if (method === "eth_getBlockByNumber") return { timestamp: "0x" + now.toString(16) };
    if (method === "eth_call") {
      const arg = params[0] as { to: string; data: string };
      const to = arg.to.toLowerCase();
      if (arg.data === "0x313ce567") {
        if (to === market.tokenAddress) return "0x" + word(18n);
        if (to === market.quoteAssetAddress) return "0x" + word(6n);
        return "0x" + word(8n);
      }
      if (to === market.stateViewAddress && arg.data.startsWith("0xc815641c")) return slot0;
      if (to === market.stateViewAddress && arg.data.startsWith("0xfa6793d5")) return "0x" + word(100_000n);
      if (to === market.hookAddress && arg.data.startsWith("0xad091230")) return hookConfig;
      if (to === market.quoterAddress) {
        const amount = BigInt("0x" + arg.data.slice(74 + 6 * 64, 74 + 7 * 64));
        return "0x" + word(amount * quoteOutputBps / 10_000n) + word(100_000n);
      }
      if (to === market.ethUsdFeedAddress.toLowerCase() && arg.data === "0x7284e416") return abiString("ETH / USD");
      if (to === market.usdgUsdFeedAddress.toLowerCase() && arg.data === "0x7284e416") return abiString("USDG / USD");
      if (to === market.ethUsdFeedAddress.toLowerCase() && arg.data === "0xfeaf968c") return feedRound(157_650_558_944n);
      if (to === market.usdgUsdFeedAddress.toLowerCase() && arg.data === "0xfeaf968c") return feedRound(99_999_000n);
    }
    return overrides[method] ?? null;
  };
  return { rpc, calls };
}

test("reads live decimals, pool state, Pons fee policy, caller-specific quotes and dynamic execution cost", async () => {
  const { rpc, calls } = fixture();
  const provider = createPonsV4ReadOnlyProvider(rpc);
  const evidence = await provider.readCycleEvidence({
    chainId: 4663,
    protocolVersion: "UNISWAP_V4_PONS_HOOK",
    poolType: "UNISWAP_V4_SINGLETON",
    tokenAddress: market.tokenAddress,
    poolAddress: market.poolManagerAddress,
    poolId: market.poolId,
    hookAddress: market.hookAddress,
    quoteAssetAddress: market.quoteAssetAddress,
    tokenDecimals: 18,
    quoteAssetDecimals: 6,
  }, 1_000_000n, "0x00000000000000000000000000000000000000ab");
  assert.equal(evidence.expectedAbcOutputAtomic, 970_000n);
  assert.equal(evidence.expectedUsdGReturnAtomic, 940_900n);
  assert.equal(evidence.minimumAbcOutputAtomic, 960_300n);
  assert.equal(evidence.minimumUsdGReturnAtomic, 922_176n);
  assert.equal(evidence.priceImpactBps, 0n,
    "the configured 300 bps hook fee is excluded from the separate price-impact measurement");
  assert.equal(evidence.availableDepthUsdGAtomic, 2_000_000n);
  assert.equal(evidence.treasuryBalanceUsdGAtomic, undefined);
  assert.equal(calls.some(c => c.method === "eth_call" && (c.params[0] as {data:string}).data.startsWith("0x70a08231")), false,
    "quote evidence must not require a live Treasury balance read");
  assert.equal(evidence.executionCostsUsdGAtomic, 16_395n);
  assert.equal(evidence.hookFeeConfiguration?.creatorFeeBps, 270);
  assert.equal(evidence.hookFeeConfiguration?.protocolFeeBps, 30);
  assert.equal(evidence.executionCostEvidence?.gasUnits, "260000");
  const quoteCalls = calls.filter(c => c.method === "eth_call" && (c.params[0] as {to:string}).to.toLowerCase() === market.quoterAddress);
  assert.equal(quoteCalls.length, 4);
  assert.equal((quoteCalls[0]!.params[0] as {data:string}).data.slice(74 + 320, 74 + 384), word(0n));
  assert.equal((quoteCalls[1]!.params[0] as {data:string}).data.slice(74 + 320, 74 + 384), word(1n));
  assert.equal((quoteCalls[0]!.params[0] as {from:string}).from, "0x00000000000000000000000000000000000000ab");
  assert.equal((quoteCalls[1]!.params[0] as {from:string}).from, market.centralWallet);
  assert.ok(quoteCalls.every(call => call.params[1] === "0x100"), "all quote simulations use the same pinned block");
});

test("rejects wrong chain, mismatched decimals and changed Pons fee configuration", async () => {
  const wrongChain: RpcTransport = async (method) => method === "eth_chainId" ? "0x1" : null;
  await assert.rejects(readAbcPoolSnapshot(wrongChain), /Wrong Robinhood Chain ID/);
  const wrongDecimals: RpcTransport = async (method) => {
    if (method === "eth_chainId") return "0x1237";
    if (method === "eth_call") return "0x" + word(6n);
    return method === "eth_getCode" ? "0x6001" : method === "eth_blockNumber" ? "0x1" : null;
  };
  await assert.rejects(readAbcPoolSnapshot(wrongDecimals), /Live token decimals/);
  const { rpc } = fixture();
  const changedFee: RpcTransport = async (method, params) => {
    if (method === "eth_call") {
      const arg = params[0] as {to:string;data:string};
      if (arg.to.toLowerCase() === market.hookAddress && arg.data.startsWith("0xad091230")) {
        const bad = hookConfig.slice(0, 2 + 6*64) + word(250n) + hookConfig.slice(2 + 7*64);
        return bad;
      }
    }
    return rpc(method, params);
  };
  await assert.rejects(readAbcPoolSnapshot(changedFee), /approved ABC 270\/30 bps split/);
});

test("measures residual price impact after removing the hook fee, not the fee itself", async () => {
  const { rpc } = fixture({ quoteOutputBps: "9603" });
  const provider = createPonsV4ReadOnlyProvider(rpc);
  const evidence = await provider.readCycleEvidence({
    chainId: 4663,
    protocolVersion: "UNISWAP_V4_PONS_HOOK",
    poolType: "UNISWAP_V4_SINGLETON",
    tokenAddress: market.tokenAddress,
    poolAddress: market.poolManagerAddress,
    poolId: market.poolId,
    hookAddress: market.hookAddress,
    quoteAssetAddress: market.quoteAssetAddress,
    tokenDecimals: 18,
    quoteAssetDecimals: 6,
  }, 1_000_000n, "0x00000000000000000000000000000000000000ab");
  assert.equal(evidence.priceImpactBps, 100n);
});


test("fails closed when the pinned market block has no timestamp", async () => {
  const { rpc } = fixture();
  const missingTimestamp: RpcTransport = async (method, params) => {
    if (method === "eth_getBlockByNumber") return {};
    return rpc(method, params);
  };
  const provider = createPonsV4ReadOnlyProvider(missingTimestamp);
  await assert.rejects(provider.readCycleEvidence({
    chainId: 4663, protocolVersion: "UNISWAP_V4_PONS_HOOK", poolType: "UNISWAP_V4_SINGLETON",
    tokenAddress: market.tokenAddress, poolAddress: market.poolManagerAddress, poolId: market.poolId,
    hookAddress: market.hookAddress, quoteAssetAddress: market.quoteAssetAddress,
    tokenDecimals: 18, quoteAssetDecimals: 6,
  }, 1_000_000n, "0x00000000000000000000000000000000000000ab"), /block timestamp is unavailable/);
});
