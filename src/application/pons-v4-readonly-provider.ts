import { ABC_PONS_V4_MARKET as market } from "./abc-pons-v4-market.js";
import type { QuoteMarketConfiguration, TrustedCycleQuoteEvidence, TrustedCycleQuoteProvider } from "./participant-quote-api.js";

const ADDRESS = /^0x[0-9a-f]{40}$/i;
const HEX32 = /^0x[0-9a-f]{64}$/i;
const WORD = 64;
const pad = (value: string) => value.replace(/^0x/, "").toLowerCase().padStart(WORD, "0");
const asWord = (value: bigint) => value.toString(16).padStart(WORD, "0");
const parseWord = (data: string, index: number) => BigInt("0x" + data.replace(/^0x/, "").slice(index * WORD, (index + 1) * WORD));
const rpcHex = (value: bigint) => "0x" + value.toString(16);
const addressAt = (data: string, index: number) => "0x" + data.replace(/^0x/, "").slice(index * WORD + 24, (index + 1) * WORD);
const signedWord = (data: string, index: number) => {
  const value = parseWord(data, index);
  return value >= (1n << 255n) ? value - (1n << 256n) : value;
};
function decodeAbiString(data: string): string {
  if (typeof data !== "string" || !/^0x[0-9a-f]+$/i.test(data)) throw new Error("Invalid ABI string response from gas oracle");
  const offset = Number(parseWord(data, 0));
  const length = Number(parseWord(data, offset / 32));
  const start = 2 + offset * 2 + 64;
  const bytes = data.slice(start, start + length * 2).match(/.{2}/g) ?? [];
  return bytes.map((byte) => String.fromCharCode(Number.parseInt(byte, 16))).join("");
}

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
  hookFeeConfiguration: {
    creatorTaxBps: number;
    protocolFeeShareBps: number;
    hookFeeBps: number;
    creatorFeeBps: number;
    protocolFeeBps: number;
    buybackBurnBps: number;
    maxInternalPriceImpactBps: number;
    buybackEnabled: boolean;
    buybackVestingSeconds: bigint;
  };
}

export async function readAbcPoolSnapshot(rpc: RpcTransport): Promise<LivePoolSnapshot> {
  const chainId = BigInt(String(await rpc("eth_chainId", [])));
  if (chainId !== 4663n) throw new Error("Wrong Robinhood Chain ID");
  // Pin every state read to one block so price, liquidity, hook policy and code
  // cannot be mixed across adjacent blocks.
  const blockNumber = BigInt(String(await rpc("eth_blockNumber", [])));
  const blockTag = rpcHex(blockNumber);
  const [abcDecimals, usdgDecimals, poolManagerCode, quoterCode, stateViewCode, hookCode, abcTokenCode, usdgTokenCode, feeEscrowCode, routerCode, permit2Code, slot0, liquidity, hookConfigRaw] = await Promise.all([
    rpc("eth_call", [{ to: market.tokenAddress, data: "0x313ce567" }, blockTag]),
    rpc("eth_call", [{ to: market.quoteAssetAddress, data: "0x313ce567" }, blockTag]),
    rpc("eth_getCode", [market.poolManagerAddress, blockTag]),
    rpc("eth_getCode", [market.quoterAddress, blockTag]),
    rpc("eth_getCode", [market.stateViewAddress, blockTag]),
    rpc("eth_getCode", [market.hookAddress, blockTag]),
    rpc("eth_getCode", [market.tokenAddress, blockTag]),
    rpc("eth_getCode", [market.quoteAssetAddress, blockTag]),
    rpc("eth_getCode", [market.feeEscrowAddress, blockTag]),
    rpc("eth_getCode", [market.universalRouterAddress, blockTag]),
    rpc("eth_getCode", [market.permit2Address, blockTag]),
    rpc("eth_call", [{ to: market.stateViewAddress, data: "0xc815641c" + market.poolId.slice(2) }, blockTag]),
    rpc("eth_call", [{ to: market.stateViewAddress, data: "0xfa6793d5" + market.poolId.slice(2) }, blockTag]),
    rpc("eth_call", [{ to: market.hookAddress, data: "0xad091230" + market.poolId.slice(2) }, blockTag]),
  ]);
  const decimalsA = Number(BigInt(String(abcDecimals)));
  const decimalsQ = Number(BigInt(String(usdgDecimals)));
  if (decimalsA !== market.expectedTokenDecimals || decimalsQ !== market.expectedQuoteDecimals) {
    throw new Error("Live token decimals do not match the reviewed ABC/USDG configuration");
  }
  for (const code of [poolManagerCode, quoterCode, stateViewCode, hookCode, abcTokenCode, usdgTokenCode, feeEscrowCode, routerCode, permit2Code]) {
    if (typeof code !== "string" || code === "0x" || !/^0x[0-9a-f]+$/i.test(code)) throw new Error("Required v4 contract has no deployed bytecode");
  }
  if (typeof slot0 !== "string" || !/^0x[0-9a-f]{256}$/i.test(slot0)) throw new Error("StateView returned invalid slot0");
  if (typeof liquidity !== "string" || !/^0x[0-9a-f]{64}$/i.test(liquidity)) throw new Error("StateView returned invalid liquidity");
  if (typeof hookConfigRaw !== "string" || !/^0x[0-9a-f]{832}$/i.test(hookConfigRaw)) throw new Error("Pons hook returned invalid ABC launch configuration");
  const hookFeeConfiguration = {
    registered: parseWord(hookConfigRaw, 0) === 1n,
    memecoinIsCurrency0: parseWord(hookConfigRaw, 1) === 1n,
    memecoin: addressAt(hookConfigRaw, 2),
    quoteToken: addressAt(hookConfigRaw, 3),
    creator: addressAt(hookConfigRaw, 4),
    buybackCreatorRecipient: addressAt(hookConfigRaw, 5),
    creatorTaxBps: Number(parseWord(hookConfigRaw, 6)),
    protocolFeeShareBps: Number(parseWord(hookConfigRaw, 7)),
    buybackBurnBps: Number(parseWord(hookConfigRaw, 8)),
    hookFeeBps: Number(parseWord(hookConfigRaw, 9)),
    maxInternalPriceImpactBps: Number(parseWord(hookConfigRaw, 10)),
    buybackEnabled: parseWord(hookConfigRaw, 11) === 1n,
    buybackVestingSeconds: parseWord(hookConfigRaw, 12),
  };
  const creatorFeeBps = hookFeeConfiguration.creatorTaxBps +
    hookFeeConfiguration.hookFeeBps * (10_000 - hookFeeConfiguration.protocolFeeShareBps) / 10_000;
  const protocolFeeBps = hookFeeConfiguration.hookFeeBps * hookFeeConfiguration.protocolFeeShareBps / 10_000;
  if (!hookFeeConfiguration.registered || !hookFeeConfiguration.memecoinIsCurrency0 ||
      hookFeeConfiguration.memecoin.toLowerCase() !== market.tokenAddress ||
      hookFeeConfiguration.quoteToken.toLowerCase() !== market.quoteAssetAddress ||
      hookFeeConfiguration.creator.toLowerCase() !== market.centralWallet ||
      hookFeeConfiguration.buybackCreatorRecipient.toLowerCase() !== market.centralWallet ||
      hookFeeConfiguration.creatorTaxBps !== market.expectedCreatorTaxBps ||
      hookFeeConfiguration.protocolFeeShareBps !== market.expectedProtocolFeeShareBps ||
      hookFeeConfiguration.buybackBurnBps !== market.expectedBuybackBurnBps ||
      hookFeeConfiguration.hookFeeBps !== market.expectedHookFeeBps ||
      hookFeeConfiguration.maxInternalPriceImpactBps !== market.expectedMaxInternalPriceImpactBps ||
      hookFeeConfiguration.buybackEnabled !== market.expectedBuybackEnabled ||
      hookFeeConfiguration.buybackVestingSeconds !== BigInt(market.expectedBuybackVestingSeconds) ||
      creatorFeeBps !== market.expectedCreatorFeeBps ||
      protocolFeeBps !== market.expectedProtocolFeeBps ||
      creatorFeeBps + protocolFeeBps !== market.expectedTotalFeeBps) {
    throw new Error("Live Pons hook fee configuration differs from the approved ABC 270/30 bps split");
  }
  const raw = slot0.slice(2);
  const tickRaw = parseWord("0x" + raw.slice(64, 128), 0);
  const tick = tickRaw >= (1n << 255n) ? tickRaw - (1n << 256n) : tickRaw;
  return {
    blockNumber,
    tokenDecimals: decimalsA,
    quoteDecimals: decimalsQ,
    sqrtPriceX96: parseWord(slot0, 0),
    tick,
    protocolFee: parseWord(slot0, 2),
    lpFee: parseWord(slot0, 3),
    activeLiquidity: parseWord(liquidity, 0),
    hookFeeConfiguration: {
      creatorTaxBps: hookFeeConfiguration.creatorTaxBps,
      protocolFeeShareBps: hookFeeConfiguration.protocolFeeShareBps,
      hookFeeBps: hookFeeConfiguration.hookFeeBps,
      creatorFeeBps,
      protocolFeeBps,
      buybackBurnBps: hookFeeConfiguration.buybackBurnBps,
      maxInternalPriceImpactBps: hookFeeConfiguration.maxInternalPriceImpactBps,
      buybackEnabled: hookFeeConfiguration.buybackEnabled,
      buybackVestingSeconds: hookFeeConfiguration.buybackVestingSeconds,
    },
  };
}

export async function estimateExecutionCostUsdGAtomic(rpc: RpcTransport, swapGasEstimate: bigint, blockTag = "latest"): Promise<{ amount: bigint; evidence: Record<string, string> }> {
  const [gasPriceRaw, ethDecimalsRaw, usdgDecimalsRaw, ethCode, usdgCode, ethDescriptionRaw, usdgDescriptionRaw, ethRound, usdgRound] = await Promise.all([
    rpc("eth_gasPrice", []),
    rpc("eth_call", [{ to: market.ethUsdFeedAddress, data: "0x313ce567" }, blockTag]),
    rpc("eth_call", [{ to: market.usdgUsdFeedAddress, data: "0x313ce567" }, blockTag]),
    rpc("eth_getCode", [market.ethUsdFeedAddress, blockTag]),
    rpc("eth_getCode", [market.usdgUsdFeedAddress, blockTag]),
    rpc("eth_call", [{ to: market.ethUsdFeedAddress, data: "0x7284e416" }, blockTag]),
    rpc("eth_call", [{ to: market.usdgUsdFeedAddress, data: "0x7284e416" }, blockTag]),
    rpc("eth_call", [{ to: market.ethUsdFeedAddress, data: "0xfeaf968c" }, blockTag]),
    rpc("eth_call", [{ to: market.usdgUsdFeedAddress, data: "0xfeaf968c" }, blockTag]),
  ]);
  if (Number(BigInt(String(ethDecimalsRaw))) !== 8 || Number(BigInt(String(usdgDecimalsRaw))) !== 8) {
    throw new Error("Unexpected gas oracle decimal precision");
  }
  for (const code of [ethCode, usdgCode]) if (typeof code !== "string" || code === "0x") throw new Error("Gas oracle has no deployed bytecode");
  if (decodeAbiString(String(ethDescriptionRaw)) !== "ETH / USD" ||
      decodeAbiString(String(usdgDescriptionRaw)) !== "USDG / USD") throw new Error("Gas oracle identity mismatch");
  const ethUsd = signedWord(String(ethRound), 1);
  const usdgUsd = signedWord(String(usdgRound), 1);
  const ethUpdatedAt = parseWord(String(ethRound), 3);
  const usdgUpdatedAt = parseWord(String(usdgRound), 3);
  const now = BigInt(Math.floor(Date.now() / 1000));
  if (ethUsd <= 0n || usdgUsd <= 0n || ethUpdatedAt > now || usdgUpdatedAt > now ||
      now - ethUpdatedAt > 86_400n || now - usdgUpdatedAt > 86_400n) {
    throw new Error("ETH/USD or USDG/USD gas oracle is invalid or stale");
  }
  const gasPriceWei = BigInt(String(gasPriceRaw));
  const gasUnits = swapGasEstimate + 160_000n; // ABC buy plus participant ABC transfer and treasury USDG payout.
  const gasCostWei = gasUnits * gasPriceWei * 2n; // 2x safety margin for router/transfer overhead.
  const amount = gasCostWei * ethUsd * (10n ** 6n) / ((10n ** 18n) * usdgUsd);
  return {
    amount,
    evidence: {
      gasUnits: gasUnits.toString(),
      gasPriceWei: gasPriceWei.toString(),
      ethUsdAnswer: ethUsd.toString(),
      ethUsdUpdatedAt: ethUpdatedAt.toString(),
      usdgUsdAnswer: usdgUsd.toString(),
      usdgUsdUpdatedAt: usdgUpdatedAt.toString(),
      safetyMultiplier: "2",
    },
  };
}

export function createPonsV4ReadOnlyProvider(rpc: RpcTransport): TrustedCycleQuoteProvider {
  return {
    async readCycleEvidence(configuration: Readonly<QuoteMarketConfiguration>, inputUsdGAtomic: bigint, participantWallet: string, abcQuantityAtomic?: bigint): Promise<TrustedCycleQuoteEvidence> {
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
      const blockTag = rpcHex(snapshot.blockNumber);
      if (snapshot.activeLiquidity <= 0n || snapshot.sqrtPriceX96 <= 0n) throw new Error("ABC/USDG pool has no active liquidity");
      const buyData = encodeV4Quote(false, inputUsdGAtomic);
      const buy = await rpc("eth_call", [{ from: participantWallet, to: market.quoterAddress, data: buyData }, blockTag]);
      if (typeof buy !== "string" || !/^0x[0-9a-f]{128}$/i.test(buy)) throw new Error("Invalid ABC buy quote");
      const expectedAbc = parseWord(buy, 0);
      const buyGasEstimate = parseWord(buy, 1);
      if (expectedAbc <= 0n || buyGasEstimate <= 0n) throw new Error("ABC buy quote returned zero or missing gas estimate");
      const sellAbcInput = abcQuantityAtomic ?? expectedAbc;
      if (sellAbcInput <= 0n) throw new Error("ABC sellback quantity must be positive");
      const sellData = encodeV4Quote(true, sellAbcInput);
      const sell = await rpc("eth_call", [{ from: market.centralWallet, to: market.quoterAddress, data: sellData }, blockTag]);
      if (typeof sell !== "string" || !/^0x[0-9a-f]{128}$/i.test(sell)) throw new Error("Invalid USDG sell quote");
      const expectedUsdG = parseWord(sell, 0);
      const sellGasEstimate = parseWord(sell, 1);
      if (sellGasEstimate <= 0n) throw new Error("ABC return sell quote omitted gas estimate");
      if (expectedUsdG <= 0n) throw new Error("USDG sell quote returned zero");
      const probeAmount = inputUsdGAtomic * 2n;
      const probe = await rpc("eth_call", [{ from: participantWallet, to: market.quoterAddress, data: encodeV4Quote(false, probeAmount) }, blockTag]);
      if (typeof probe !== "string" || !/^0x[0-9a-f]{128}$/i.test(probe) || parseWord(probe, 0) <= 0n) {
        throw new Error("Pool cannot demonstrate minimum 2x quote depth");
      }
      const minAbc = sellAbcInput * (10_000n - market.slippageBps) / 10_000n;
      const sellMinimum = await rpc("eth_call", [{ from: market.centralWallet, to: market.quoterAddress, data: encodeV4Quote(true, minAbc) }, blockTag]);
      if (typeof sellMinimum !== "string" || !/^0x[0-9a-f]{128}$/i.test(sellMinimum)) throw new Error("Invalid minimum-output sell simulation");
      const minUsdG = parseWord(sellMinimum, 0) * (10_000n - market.slippageBps) / 10_000n;
      // Pool sqrt price is currency1 raw units per currency0 raw unit.
      // Both calculations stay in atomic units, so decimal scaling cancels.
      const sqrtPriceSquared = snapshot.sqrtPriceX96 * snapshot.sqrtPriceX96;
      const q192 = 1n << 192n;
      const probeOutputAbc = parseWord(probe, 0);
      // The Quoter output already includes the reviewed 270/30 bps hook fee.
      // Normalize spot inputs by that fee before measuring price impact so the
      // 3% fee is not incorrectly counted again as slippage.
      const totalHookFeeBps = BigInt(snapshot.hookFeeConfiguration.creatorFeeBps + snapshot.hookFeeConfiguration.protocolFeeBps);
      if (totalHookFeeBps < 0n || totalHookFeeBps >= 10_000n) throw new Error("Invalid live hook fee for price-impact normalization");
      const netProbeInput = probeAmount * (10_000n - totalHookFeeBps) / 10_000n;
      const spotProbeAbc = netProbeInput * q192 / sqrtPriceSquared;
      const probeDifference = spotProbeAbc > probeOutputAbc ? spotProbeAbc - probeOutputAbc : probeOutputAbc - spotProbeAbc;
      const probeImpactBps = probeDifference * 10_000n / (spotProbeAbc > 0n ? spotProbeAbc : 1n);
      if (probeImpactBps > BigInt(market.expectedMaxInternalPriceImpactBps)) {
        throw new Error("2x executable depth exceeds the reviewed price-impact limit");
      }
      const netBuyInput = inputUsdGAtomic * (10_000n - totalHookFeeBps) / 10_000n;
      const spotAbc = netBuyInput * q192 / sqrtPriceSquared;
      const buyDifference = spotAbc > expectedAbc ? spotAbc - expectedAbc : expectedAbc - spotAbc;
      const buyImpact = buyDifference * 10_000n / (spotAbc > 0n ? spotAbc : 1n);
      const spotSellGross = sellAbcInput * sqrtPriceSquared / q192;
      const spotSell = spotSellGross * (10_000n - totalHookFeeBps) / 10_000n;
      const sellDifference = spotSell > expectedUsdG ? spotSell - expectedUsdG : expectedUsdG - spotSell;
      const sellImpact = sellDifference * 10_000n / (spotSell > 0n ? spotSell : 1n);
      const impact = buyImpact > sellImpact ? buyImpact : sellImpact;
      const blockNumber = snapshot.blockNumber;
      // Quote eligibility is based on the persistent accrued-fee reserve ledger,
      // never on a pre-payout wallet-balance probe. Keep evidence timestamped by
      // the exact pinned market block; missing timestamp data fails closed.
      const blockData = await rpc("eth_getBlockByNumber", [rpcHex(blockNumber), false]) as { timestamp?: string };
      if (!blockData || typeof blockData.timestamp !== "string" || !/^0x[0-9a-f]+$/i.test(blockData.timestamp)) {
        throw new Error("Pinned market block timestamp is unavailable");
      }
      const observedAtMs = Number(BigInt(blockData.timestamp) * 1000n);
      if (!Number.isSafeInteger(observedAtMs) || observedAtMs <= 0) {
        throw new Error("Pinned market block timestamp is invalid");
      }
      const executionCost = await estimateExecutionCostUsdGAtomic(rpc, buyGasEstimate > sellGasEstimate ? buyGasEstimate : sellGasEstimate, blockTag);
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
        expectedAbcOutputAtomic: sellAbcInput,
        minimumAbcOutputAtomic: minAbc,
        expectedUsdGReturnAtomic: expectedUsdG,
        minimumUsdGReturnAtomic: minUsdG,
        executionCostsUsdGAtomic: executionCost.amount,
        priceImpactBps: impact,
        availableDepthUsdGAtomic: probeAmount,
        observedAtMs,
        expiresAtMs: observedAtMs + 20_000,
        poolIdentityVerified: true,
        hookFeeConfiguration: snapshot.hookFeeConfiguration,
        executionCostEvidence: executionCost.evidence,
      };
    },
  };
}

export const ABC_PONS_POOL_ID = market.poolId;
