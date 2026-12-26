import { ABC_PONS_V4_MARKET as market } from "./abc-pons-v4-market.js";
import type { QuoteMarketConfiguration, TrustedCycleQuoteEvidence, TrustedCycleQuoteProvider } from "./participant-quote-api.js";

const ADDRESS = /^0x[0-9a-f]{40}$/i;
const HEX32 = /^0x[0-9a-f]{64}$/i;
const WORD = 64;
const pad = (value: string) => value.replace(/^0x/, "").toLowerCase().padStart(WORD, "0");
const asWord = (value: bigint) => value.toString(16).padStart(WORD, "0");
const parseWord = (data: string, index: number) => BigInt("0x" + data.replace(/^0x/, "").slice(index * WORD, (index + 1) * WORD));
const rpcHex = (value: bigint) => "0x" + value.toString(16);

export interface RpcTransport {
  (method: string, params: unknown[]): Promise<unknown>;
}

export function createRobinhoodRpcTransport(url: string, fetcher: typeof fetch = fetch): RpcTransport {
  if (!url || !/^https:\/\//i.test(url)) throw new Error("ABC_ROBINHOOD_RPC_URL must be an HTTPS RPC endpoint");
  let id = 0;
  return async (method, params) => {
    const response = await fetcher(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params }),
      signal: AbortSignal.timeout(12_000),
    });
    if (!response.ok) throw new Error("Robinhood RPC HTTP failure");
    const payload = await response.json() as { result?: unknown; error?: { message?: string } };
    if (payload.error || payload.result === undefined) throw new Error(payload.error?.message ?? "Robinhood RPC returned no result");
    return payload.result;
  };
}

export function encodeV4Quote(zeroForOne: boolean, amount: bigint): string {
  // IV4Quoter.quoteExactInputSingle(QuoteExactSingleParams).
  // Selector is from the deployed Uniswap v4 Quoter ABI on Robinhood Chain.
  const tuple = [
    pad(market.currency0), pad(market.currency1), asWord(BigInt(market.fee)),
    asWord(BigInt(market.tickSpacing)), pad(market.hookAddress),
    asWord(zeroForOne ? 1n : 0n), asWord(amount), asWord(8n * 32n),
    asWord(0n),
  ].join("");
  return "0xaa9d21cb" + asWord(32n) + tuple;
}

export interface LivePoolSnapshot {
  blockNumber: bigint;
  tokenDecimals: number;
  quoteDecimals: number;
  sqrtPriceX96: bigint;
  tick: bigint;
  protocolFee: bigint;
  lpFee: bigint;
  activeLiquidity: bigint;
}

export async function readAbcPoolSnapshot(rpc: RpcTransport): Promise<LivePoolSnapshot> {
  const chainId = BigInt(String(await rpc("eth_chainId", [])));
  if (chainId !== 4663n) throw new Error("Wrong Robinhood Chain ID");
  const [abcDecimals, usdgDecimals, poolManagerCode, quoterCode, stateViewCode, hookCode, abcTokenCode, usdgTokenCode, slot0, liquidity, block] = await Promise.all([
    rpc("eth_call", [{ to: market.tokenAddress, data: "0x313ce567" }, "latest"]),
    rpc("eth_call", [{ to: market.quoteAssetAddress, data: "0x313ce567" }, "latest"]),
    rpc("eth_getCode", [market.poolManagerAddress, "latest"]),
    rpc("eth_getCode", [market.quoterAddress, "latest"]),
    rpc("eth_getCode", [market.stateViewAddress, "latest"]),
    rpc("eth_getCode", [market.hookAddress, "latest"]),
    rpc("eth_getCode", [market.tokenAddress, "latest"]),
    rpc("eth_getCode", [market.quoteAssetAddress, "latest"]),
    rpc("eth_call", [{ to: market.stateViewAddress, data: "0xc815641c" + market.poolId.slice(2) }, "latest"]),
    rpc("eth_call", [{ to: market.stateViewAddress, data: "0xfa6793d5" + market.poolId.slice(2) }, "latest"]),
    rpc("eth_blockNumber", []),
  ]);
  const decimalsA = Number(BigInt(String(abcDecimals)));
  const decimalsQ = Number(BigInt(String(usdgDecimals)));
  if (decimalsA !== market.expectedTokenDecimals || decimalsQ !== market.expectedQuoteDecimals) {
    throw new Error("Live token decimals do not match the reviewed ABC/USDG configuration");
  }
  for (const code of [poolManagerCode, quoterCode, stateViewCode, hookCode, abcTokenCode, usdgTokenCode]) {
    if (typeof code !== "string" || code === "0x" || !/^0x[0-9a-f]+$/i.test(code)) throw new Error("Required v4 contract has no deployed bytecode");
  }
  if (typeof slot0 !== "string" || !/^0x[0-9a-f]{256}$/i.test(slot0)) throw new Error("StateView returned invalid slot0");
  if (typeof liquidity !== "string" || !/^0x[0-9a-f]{64}$/i.test(liquidity)) throw new Error("StateView returned invalid liquidity");
  const raw = slot0.slice(2);
  const tickRaw = parseWord("0x" + raw.slice(64, 128), 0);
  const tick = tickRaw >= (1n << 255n) ? tickRaw - (1n << 256n) : tickRaw;
  return {
    blockNumber: BigInt(String(block)),
    tokenDecimals: decimalsA,
    quoteDecimals: decimalsQ,
    sqrtPriceX96: parseWord(slot0, 0),
    tick,
    protocolFee: parseWord(slot0, 2),
    lpFee: parseWord(slot0, 3),
    activeLiquidity: parseWord(liquidity, 0),
  };
}

export function createPonsV4ReadOnlyProvider(rpc: RpcTransport, executionCostUsdGAtomic: bigint): TrustedCycleQuoteProvider {
  if (executionCostUsdGAtomic < 0n) throw new Error("Execution cost estimate must be non-negative");
  return {
    async readCycleEvidence(configuration: Readonly<QuoteMarketConfiguration>, inputUsdGAtomic: bigint, participantWallet: string): Promise<TrustedCycleQuoteEvidence> {
      if (configuration.chainId !== market.chainId ||
          configuration.tokenAddress.toLowerCase() !== market.tokenAddress ||
          configuration.quoteAssetAddress.toLowerCase() !== market.quoteAssetAddress ||
          configuration.poolAddress.toLowerCase() !== market.poolManagerAddress ||
          configuration.poolId.toLowerCase() !== market.poolId ||
          configuration.hookAddress.toLowerCase() !== market.hookAddress) {
        throw new Error("ABC Pons v4 market identity mismatch");
      }
      if (!ADDRESS.test(participantWallet) || !ADDRESS.test(market.centralWallet) ||
          !ADDRESS.test(market.tokenAddress) || !ADDRESS.test(market.quoteAssetAddress) || !HEX32.test(market.poolId)) {
        throw new Error("Invalid trusted ABC market constants");
      }
      const snapshot = await readAbcPoolSnapshot(rpc);
      if (snapshot.activeLiquidity <= 0n || snapshot.sqrtPriceX96 <= 0n) throw new Error("ABC/USDG pool has no active liquidity");
      const buyData = encodeV4Quote(false, inputUsdGAtomic);
      const buy = await rpc("eth_call", [{ from: participantWallet, to: market.quoterAddress, data: buyData }, "latest"]);
      if (typeof buy !== "string" || !/^0x[0-9a-f]{128}$/i.test(buy)) throw new Error("Invalid ABC buy quote");
      const expectedAbc = parseWord(buy, 0);
      if (expectedAbc <= 0n) throw new Error("ABC buy quote returned zero");
      const sellData = encodeV4Quote(true, expectedAbc);
      const sell = await rpc("eth_call", [{ from: market.centralWallet, to: market.quoterAddress, data: sellData }, "latest"]);
      if (typeof sell !== "string" || !/^0x[0-9a-f]{128}$/i.test(sell)) throw new Error("Invalid USDG sell quote");
      const expectedUsdG = parseWord(sell, 0);
      if (expectedUsdG <= 0n) throw new Error("USDG sell quote returned zero");
      const probeAmount = inputUsdGAtomic * 2n;
      const probe = await rpc("eth_call", [{ from: participantWallet, to: market.quoterAddress, data: encodeV4Quote(false, probeAmount) }, "latest"]);
      if (typeof probe !== "string" || !/^0x[0-9a-f]{128}$/i.test(probe) || parseWord(probe, 0) <= 0n) {
        throw new Error("Pool cannot demonstrate minimum 2x quote depth");
      }
      const minAbc = expectedAbc * (10_000n - market.slippageBps) / 10_000n;
      const sellMinimum = await rpc("eth_call", [{ from: market.centralWallet, to: market.quoterAddress, data: encodeV4Quote(true, minAbc) }, "latest"]);
      if (typeof sellMinimum !== "string" || !/^0x[0-9a-f]{128}$/i.test(sellMinimum)) throw new Error("Invalid minimum-output sell simulation");
      const minUsdG = parseWord(sellMinimum, 0) * (10_000n - market.slippageBps) / 10_000n;
      // Pool sqrt price is currency1 raw units per currency0 raw unit.
      // Both calculations stay in atomic units, so decimal scaling cancels.
      const sqrtPriceSquared = snapshot.sqrtPriceX96 * snapshot.sqrtPriceX96;
      const q192 = 1n << 192n;
      const spotAbc = inputUsdGAtomic * q192 / sqrtPriceSquared;
      const buyDifference = spotAbc > expectedAbc ? spotAbc - expectedAbc : expectedAbc - spotAbc;
      const buyImpact = buyDifference * 10_000n / (spotAbc > 0n ? spotAbc : 1n);
      const spotSell = expectedAbc * sqrtPriceSquared / q192;
      const sellDifference = spotSell > expectedUsdG ? spotSell - expectedUsdG : expectedUsdG - spotSell;
      const sellImpact = sellDifference * 10_000n / (spotSell > 0n ? spotSell : 1n);
      const impact = buyImpact > sellImpact ? buyImpact : sellImpact;
      const blockNumber = snapshot.blockNumber;
      const blockData = await rpc("eth_getBlockByNumber", [rpcHex(blockNumber), false]) as { timestamp?: string };
      const observedAtMs = blockData?.timestamp ? Number(BigInt(blockData.timestamp) * 1000n) : Date.now();
      return {
        source: "PONS_FAMILY",
        chainId: market.chainId,
        protocolVersion: "UNISWAP_V4_PONS_HOOK",
        poolType: "UNISWAP_V4_SINGLETON",
        tokenAddress: market.tokenAddress,
        poolAddress: market.poolManagerAddress,
        poolId: market.poolId,
        hookAddress: market.hookAddress,
        quoteAssetAddress: market.quoteAssetAddress,
        tokenDecimals: snapshot.tokenDecimals,
        quoteAssetDecimals: snapshot.quoteDecimals,
        inputUsdGAtomic,
        expectedAbcOutputAtomic: expectedAbc,
        minimumAbcOutputAtomic: minAbc,
        expectedUsdGReturnAtomic: expectedUsdG,
        minimumUsdGReturnAtomic: minUsdG,
        executionCostsUsdGAtomic: executionCostUsdGAtomic,
        priceImpactBps: impact,
        availableDepthUsdGAtomic: probeAmount,
        observedAtMs,
        expiresAtMs: Math.min(Date.now(), observedAtMs) + 4_000,
        poolIdentityVerified: true,
      };
    },
  };
}

export const ABC_PONS_POOL_ID = market.poolId;
