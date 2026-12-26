import test from "node:test";
import assert from "node:assert/strict";
import { ABC_PONS_V4_MARKET as market } from "./abc-pons-v4-market.js";
import { createPonsV4ReadOnlyProvider, encodeV4Quote, readAbcPoolSnapshot, type RpcTransport } from "./pons-v4-readonly-provider.js";

const word = (n: bigint) => n.toString(16).padStart(64, "0");
const addressWord = (address: string) => address.slice(2).toLowerCase().padStart(64, "0");
const slot0 = "0x" + word(1n << 96n) + word(0n) + word(0n) + word(0n);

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
  const rpc: RpcTransport = async (method, params) => {
    calls.push({ method, params });
    if (method === "eth_chainId") return "0x1237";
    if (method === "eth_getCode") return "0x6001600055";
    if (method === "eth_blockNumber") return "0x100";
    if (method === "eth_getBlockByNumber") return { timestamp: "0x" + Math.floor(Date.now() / 1000).toString(16) };
    if (method === "eth_call") {
      const arg = params[0] as { to: string; data: string };
      if (arg.data === "0x313ce567") {
        return arg.to.toLowerCase() === market.tokenAddress ? "0x" + word(18n) : "0x" + word(6n);
      }
      if (arg.to.toLowerCase() === market.stateViewAddress && arg.data.startsWith("0xc815641c")) return slot0;
      if (arg.to.toLowerCase() === market.stateViewAddress && arg.data.startsWith("0xfa6793d5")) return "0x" + word(100_000n);
      if (arg.to.toLowerCase() === market.quoterAddress) return "0x" + word(5_000_000n) + word(100_000n);
    }
    return overrides[method] ?? null;
  };
  return { rpc, calls };
}

test("reads chain, live token decimals, StateView price/liquidity and both hook-aware quote directions", async () => {
  const { rpc, calls } = fixture();
  const provider = createPonsV4ReadOnlyProvider(rpc, 25n);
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
  assert.equal(evidence.expectedAbcOutputAtomic, 5_000_000n);
  assert.equal(evidence.expectedUsdGReturnAtomic, 5_000_000n);
  assert.equal(evidence.availableDepthUsdGAtomic, 2_000_000n);
  assert.equal(evidence.executionCostsUsdGAtomic, 25n);
  const quoteCalls = calls.filter(c => c.method === "eth_call" && (c.params[0] as {to:string}).to.toLowerCase() === market.quoterAddress);
  assert.equal(quoteCalls.length, 4);
  assert.equal((quoteCalls[0]!.params[0] as {data:string}).data.slice(74 + 320, 74 + 384), word(0n));
  assert.equal((quoteCalls[1]!.params[0] as {data:string}).data.slice(74 + 320, 74 + 384), word(1n));
  assert.equal((quoteCalls[0]!.params[0] as {from:string}).from, "0x00000000000000000000000000000000000000ab");
  assert.equal((quoteCalls[1]!.params[0] as {from:string}).from, market.centralWallet);
});

test("rejects wrong chain and mismatched live decimals", async () => {
  const wrongChain: RpcTransport = async (method) => method === "eth_chainId" ? "0x1" : null;
  await assert.rejects(readAbcPoolSnapshot(wrongChain), /Wrong Robinhood Chain ID/);
  const wrongDecimals: RpcTransport = async (method, params) => {
    if (method === "eth_chainId") return "0x1237";
    if (method === "eth_call") return "0x" + word(6n);
    return method === "eth_getCode" ? "0x6001" : method === "eth_blockNumber" ? "0x1" : null;
  };
  await assert.rejects(readAbcPoolSnapshot(wrongDecimals), /Live token decimals/);
});
