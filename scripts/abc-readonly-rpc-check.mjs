const market = {
  chainId: 4663,
  token: "0x31f557aaa9d3190501f7e55b8c6638e02dbd7fa2",
  usdg: "0x5fc5360d0400a0fd4f2af552add042d716f1d168",
  central: "0x7d2fdbd9d99287c866f97fa161469ce828f52dfa",
  treasuryWallet: "0xdd9bf2400f154f5fe67ea0c553652beb53b478b1",
  poolId: "0xd37ed2da511a5254d49980ffc7ed2337b02e6bb5a79588d4838cd1a05fb3361a",
  manager: "0x8366a39cc670b4001a1121b8f6a443a643e40951",
  stateView: "0xf3334192d15450cdd385c8b70e03f9a6bd9e673b",
  quoter: "0x8dc178efb8111bb0973dd9d722ebeff267c98f94",
  hook: "0xb496109611aafb4f4b3792fff19f7bc80e5d65cc",
  launcher: "0x134216de473810945cd63d6c874e7a5c42e64ced",
  feeEscrow: "0xbb7cfc31ce0f041d8c63c6a21d8c1076e29ee95c",
  fee: 0,
  tickSpacing: 200,
};
const participant = process.env.ABC_READONLY_PARTICIPANT_WALLET;
if (!/^0x[0-9a-f]{40}$/i.test(participant ?? "")) throw new Error("Read-only participant caller address missing");
const endpoints = [
  "https://rpc.mainnet.chain.robinhood.com",
  "https://robinhood.drpc.org",
  "https://triport.io/public/robinhood",
];
let endpoint = "";
let rpcId = 0;
async function rpc(method, params) {
  let last;
  // Keep the last successful endpoint as the preference, but always fail over
  // to the other public endpoints when it rate-limits or becomes unavailable.
  const candidates = endpoint ? [endpoint, ...endpoints.filter(url => url !== endpoint)] : endpoints;
  for (const url of candidates) {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const response = await fetch(url, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ jsonrpc: "2.0", id: ++rpcId, method, params }),
          signal: AbortSignal.timeout(12000),
        });
        if (!response.ok) throw new Error("HTTP " + response.status);
        const body = await response.json();
        if (body.error || body.result === undefined) throw new Error(body.error?.message ?? "Missing RPC result");
        endpoint = url;
        return body.result;
      } catch (error) {
        last = error;
        const transient = /HTTP (429|5[0-9][0-9])/.test(String(error));
        if (!transient || attempt === 1) break;
        await new Promise(resolve => setTimeout(resolve, 250 * (attempt + 1)));
      }
    }
  }
  throw new Error("All configured read-only Robinhood RPC endpoints failed for " + method + ": " + String(last));
}
const word = (n) => BigInt(n).toString(16).padStart(64, "0");
const addressWord = (a) => a.slice(2).toLowerCase().padStart(64, "0");
const parseWord = (data, index=0) => BigInt("0x" + data.slice(2 + index*64, 2 + (index+1)*64));
const eip7702Delegate = (code) => /^0xef0100[0-9a-f]{40}$/i.test(code) ? "0x" + code.slice(8) : null;
const walletExecutionMode = (code) => code === "0x"
  ? "EOA_PRIVATE_KEY_SIGNING"
  : eip7702Delegate(code)
    ? "EIP7702_DELEGATED_EOA_PRIVATE_KEY_SIGNING"
    : "CONTRACT_EXECUTION_REQUIRED";
const participantAbcBalanceRaw = await rpc("eth_call", [{
  to: market.token,
  data: "0x70a08231" + addressWord(participant),
}, "latest"]);
const participantAbcBalance = {
  wallet: participant.toLowerCase(),
  balanceAbcAtomic: BigInt(participantAbcBalanceRaw).toString(),
};
function quoteData(zeroForOne, amount) {
  const tuple = [
    addressWord(market.token), addressWord(market.usdg), word(market.fee),
    word(market.tickSpacing), addressWord(market.hook), word(zeroForOne ? 1 : 0),
    word(amount), word(256), word(0),
  ].join("");
  return "0xaa9d21cb" + word(32) + tuple;
}
async function quote(from, zeroForOne, amount) {
  const result = await rpc("eth_call", [{ from, to: market.quoter, data: quoteData(zeroForOne, amount) }, "latest"]);
  if (typeof result !== "string" || !/^0x[0-9a-f]{128}$/i.test(result)) throw new Error("Unexpected v4 Quoter return data");
  return { output: parseWord(result, 0), gasEstimate: parseWord(result, 1) };
}
const chainId = BigInt(await rpc("eth_chainId", []));
if (chainId !== 4663n) throw new Error("Wrong chain ID: " + chainId);
const [abcDecimalsRaw, usdgDecimalsRaw, managerCode, stateViewCode, quoterCode, hookCode, abcCode, usdgCode, feeEscrowCode, centralWalletCode, treasuryWalletCode, slot0, liquidity, hookConfigRaw, launchReceipt, centralUsdGBalanceRaw, feeEscrowClaimableRaw, pendingFeesRaw, pendingCreatorTaxRaw, pendingBuybackRaw, blockNumber] = await Promise.all([
  rpc("eth_call", [{ to: market.token, data: "0x313ce567" }, "latest"]),
  rpc("eth_call", [{ to: market.usdg, data: "0x313ce567" }, "latest"]),
  rpc("eth_getCode", [market.manager, "latest"]),
  rpc("eth_getCode", [market.stateView, "latest"]),
  rpc("eth_getCode", [market.quoter, "latest"]),
  rpc("eth_getCode", [market.hook, "latest"]),
  rpc("eth_getCode", [market.token, "latest"]),
  rpc("eth_getCode", [market.usdg, "latest"]),
  rpc("eth_getCode", [market.feeEscrow, "latest"]),
  rpc("eth_getCode", [market.central, "latest"]),
  rpc("eth_getCode", [market.treasuryWallet, "latest"]),
  rpc("eth_call", [{ to: market.stateView, data: "0xc815641c" + market.poolId.slice(2) }, "latest"]),
  rpc("eth_call", [{ to: market.stateView, data: "0xfa6793d5" + market.poolId.slice(2) }, "latest"]),
  rpc("eth_call", [{ to: market.hook, data: "0xad091230" + market.poolId.slice(2) }, "latest"]),
  rpc("eth_getTransactionReceipt", ["0xf63f1ca93822146ae0602ab1ec4aac93d5573224a67b123379e128e0bc45e57b"]),
  rpc("eth_call", [{ to: market.usdg, data: "0x70a08231" + addressWord(market.central) }, "latest"]),
  rpc("eth_call", [{ to: market.feeEscrow, data: "0xf59e38b7" + addressWord(market.central) + addressWord(market.usdg) }, "latest"]),
  rpc("eth_call", [{ to: market.hook, data: "0x359b4f30" + market.poolId.slice(2) + addressWord(market.usdg) }, "latest"]),
  rpc("eth_call", [{ to: market.hook, data: "0xc8eaa792" + market.poolId.slice(2) + addressWord(market.usdg) }, "latest"]),
  rpc("eth_call", [{ to: market.hook, data: "0xe356a181" + market.poolId.slice(2) + addressWord(market.usdg) }, "latest"]),
  rpc("eth_blockNumber", []),
]);
const abcDecimals = Number(BigInt(abcDecimalsRaw));
const usdgDecimals = Number(BigInt(usdgDecimalsRaw));
if (abcDecimals !== 18 || usdgDecimals !== 6) throw new Error("Decimals mismatch: ABC=" + abcDecimals + ", USDG=" + usdgDecimals);
for (const [name, code] of Object.entries({managerCode,stateViewCode,quoterCode,hookCode,abcCode,usdgCode,feeEscrowCode})) {
  if (typeof code !== "string" || code === "0x" || !/^0x[0-9a-f]+$/i.test(code)) throw new Error("No deployed bytecode: " + name);
}
if (typeof slot0 !== "string" || !/^0x[0-9a-f]{256}$/i.test(slot0)) throw new Error("Invalid StateView slot0 response");
if (typeof liquidity !== "string" || !/^0x[0-9a-f]{64}$/i.test(liquidity)) throw new Error("Invalid StateView liquidity response");
const hookConfig = {
  registered: parseWord(hookConfigRaw, 0) === 1n,
  memecoinIsCurrency0: parseWord(hookConfigRaw, 1) === 1n,
  memecoin: "0x" + hookConfigRaw.slice(2 + 2*64 + 24, 2 + 3*64),
  quoteToken: "0x" + hookConfigRaw.slice(2 + 3*64 + 24, 2 + 4*64),
  creator: "0x" + hookConfigRaw.slice(2 + 4*64 + 24, 2 + 5*64),
  buybackCreatorRecipient: "0x" + hookConfigRaw.slice(2 + 5*64 + 24, 2 + 6*64),
  creatorTaxBps: parseWord(hookConfigRaw, 6).toString(),
  protocolFeeShareBps: parseWord(hookConfigRaw, 7).toString(),
  buybackBurnBps: parseWord(hookConfigRaw, 8).toString(),
  hookFeeBps: parseWord(hookConfigRaw, 9).toString(),
  maxInternalPriceImpactBps: parseWord(hookConfigRaw, 10).toString(),
  buybackEnabled: parseWord(hookConfigRaw, 11) === 1n,
  buybackVestingSeconds: parseWord(hookConfigRaw, 12).toString(),
};
if (typeof hookConfigRaw !== "string" || !/^0x[0-9a-f]{832}$/i.test(hookConfigRaw) ||
    !hookConfig.registered || !hookConfig.memecoinIsCurrency0 ||
    hookConfig.memecoin.toLowerCase() !== market.token.toLowerCase() ||
    hookConfig.quoteToken.toLowerCase() !== market.usdg.toLowerCase() ||
    hookConfig.creator.toLowerCase() !== market.central.toLowerCase() ||
    hookConfig.buybackCreatorRecipient.toLowerCase() !== market.central.toLowerCase() ||
    hookConfig.creatorTaxBps !== "200" || hookConfig.protocolFeeShareBps !== "3000" ||
    hookConfig.buybackBurnBps !== "5000" || hookConfig.hookFeeBps !== "100" ||
    hookConfig.maxInternalPriceImpactBps !== "300" || hookConfig.buybackEnabled) {
  throw new Error("Live Pons hook fee policy differs from the approved 270/30 bps ABC split");
}
if (!launchReceipt || launchReceipt.status !== "0x1" || !launchReceipt.blockNumber) throw new Error("ABC launch transaction receipt is not successful");
const launchBlock = launchReceipt.blockNumber;
const abcLaunchMint = (launchReceipt.logs ?? []).some(log =>
  log.address?.toLowerCase() === market.token.toLowerCase() &&
  log.topics?.length === 3 &&
  log.topics[0]?.toLowerCase() === "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef" &&
  log.topics[1]?.toLowerCase() === "0x" + "0".repeat(64) &&
  typeof log.data === "string" && /^0x[0-9a-f]{64}$/i.test(log.data) && BigInt(log.data) > 0n
);
if (!abcLaunchMint) throw new Error("ABC launch receipt does not contain the token's successful mint Transfer event");
const hookFeeTopic = "0xc532c43b3423e14ef72748f1c8291238829ca0af8ba9b67975ad1483485a4b4d";
const poolFeesSweptTopic = "0x2f3c43579b9064b6f28edcf41608f3815792d274a56afe024359703cb4ea9b30";
const transferTopic = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
const centralTopic = "0x" + addressWord(market.central);
const [hookFeeLogs, sweepLogs, treasuryTransfers, centralOutgoingTransfers] = await Promise.all([
  rpc("eth_getLogs", [{ address: market.hook, fromBlock: launchBlock, toBlock: "latest", topics: [hookFeeTopic, market.poolId] }]),
  rpc("eth_getLogs", [{ address: market.hook, fromBlock: launchBlock, toBlock: "latest", topics: [poolFeesSweptTopic, market.poolId] }]),
  rpc("eth_getLogs", [{ address: market.usdg, fromBlock: launchBlock, toBlock: "latest", topics: [transferTopic, null, centralTopic] }]),
  rpc("eth_getLogs", [{ address: market.usdg, fromBlock: launchBlock, toBlock: "latest", topics: [transferTopic, centralTopic] }]),
]);
let totalHookFee = 0n, totalCreatorTax = 0n, totalCreatorAccrued = 0n, totalProtocolAccrued = 0n;
for (const log of hookFeeLogs) {
  const currency = "0x" + log.data.slice(2, 66).slice(24);
  if (currency.toLowerCase() !== market.usdg.toLowerCase()) throw new Error("ABC hook fee was collected in an unexpected currency");
  const hookFee = parseWord(log.data, 1);
  const creatorTax = parseWord(log.data, 2);
  totalHookFee += hookFee;
  totalCreatorTax += creatorTax;
  totalCreatorAccrued += creatorTax + hookFee - hookFee * 3000n / 10000n;
  totalProtocolAccrued += hookFee * 3000n / 10000n;
}

const creatorFeeTransfers = treasuryTransfers.filter(log => {
  const from = "0x" + log.topics[1].slice(-40);
  return from.toLowerCase() === market.feeEscrow.toLowerCase() || from.toLowerCase() === market.hook.toLowerCase();
});
const actualCreatorReceived = creatorFeeTransfers.reduce((sum, log) => sum + parseWord(log.data, 0), 0n);
const centralIncomingUsdG = treasuryTransfers.reduce((sum, log) => sum + parseWord(log.data, 0), 0n);
const centralOutgoingUsdG = centralOutgoingTransfers.reduce((sum, log) => sum + parseWord(log.data, 0), 0n);
const centralOutgoingSummary = centralOutgoingTransfers.slice(-50).map(log => ({
  transactionHash: log.transactionHash,
  blockNumber: BigInt(log.blockNumber).toString(),
  recipient: "0x" + log.topics[2].slice(-40),
  amountUsdGAtomic: parseWord(log.data, 0).toString(),
}));
const centralWalletTransferFlow = {
  incomingTransferCount: treasuryTransfers.length,
  incomingUsdGAtomic: centralIncomingUsdG.toString(),
  outgoingTransferCount: centralOutgoingTransfers.length,
  outgoingUsdGAtomic: centralOutgoingUsdG.toString(),
  netTransferFlowUsdGAtomic: (centralIncomingUsdG - centralOutgoingUsdG).toString(),
  latestOutgoingTransfers: centralOutgoingSummary,
};
const swapTopic = "0x40e9cecb9f5f1f1c5b9c97dec2917b7ee92e57ba5563708daca94dd84ad7112f";
const sampleFeeTx = hookFeeLogs[0]?.transactionHash ?? null;
const sampleSweepTx = sweepLogs[0]?.transactionHash ?? null;
let sampleBuyReceipt = null;
let sampleSellReceipt = null;
for (const feeLog of hookFeeLogs) {
  if (sampleBuyReceipt && sampleSellReceipt) break;
  const receipt = await rpc("eth_getTransactionReceipt", [feeLog.transactionHash]);
  const swapLogs = (receipt?.logs ?? []).filter(log =>
    log.address.toLowerCase() === market.manager.toLowerCase() &&
    log.topics[0]?.toLowerCase() === swapTopic &&
    log.topics[1]?.toLowerCase() === market.poolId.toLowerCase()
  );
  for (const swapLog of swapLogs) {
    const amount0 = BigInt("0x" + swapLog.data.slice(2, 66));
    const amount1 = BigInt("0x" + swapLog.data.slice(66, 130));
    const signed0 = amount0 >= (1n << 255n) ? amount0 - (1n << 256n) : amount0;
    const signed1 = amount1 >= (1n << 255n) ? amount1 - (1n << 256n) : amount1;
    if (!sampleBuyReceipt && signed0 > 0n && signed1 < 0n) sampleBuyReceipt = receipt;
    if (!sampleSellReceipt && signed0 < 0n && signed1 > 0n) sampleSellReceipt = receipt;
  }
}
const [sampleFeeReceipt, sampleSweepReceipt, finalizedBlock, safeBlock] = await Promise.all([
  sampleFeeTx ? rpc("eth_getTransactionReceipt", [sampleFeeTx]) : Promise.resolve(null),
  sampleSweepTx ? rpc("eth_getTransactionReceipt", [sampleSweepTx]) : Promise.resolve(null),
  rpc("eth_getBlockByNumber", ["finalized", false]).catch(() => null),
  rpc("eth_getBlockByNumber", ["safe", false]).catch(() => null),
]);
const summarizeReceipt = (receipt) => receipt ? {
  transactionHash: receipt.transactionHash,
  from: receipt.from,
  to: receipt.to,
  status: receipt.status,
  blockNumber: receipt.blockNumber,
  relevantLogs: (receipt.logs ?? []).filter(log =>
    [market.manager, market.token, market.usdg, market.hook, market.feeEscrow].some(address => typeof address === "string" && typeof log.address === "string" && address.toLowerCase() === log.address.toLowerCase())
  ).map(log => ({
    address: log.address,
    topics: log.topics,
    data: log.data,
    logIndex: log.logIndex,
  })),
} : null;
const sampleTransactions = {
  hookFee: summarizeReceipt(sampleFeeReceipt),
  buy: summarizeReceipt(sampleBuyReceipt),
  sell: summarizeReceipt(sampleSellReceipt),
  poolFeesSwept: summarizeReceipt(sampleSweepReceipt),
  finality: {
    finalizedBlockNumber: finalizedBlock?.number ?? null,
    safeBlockNumber: safeBlock?.number ?? null,
  },
};
const treasuryAbcInventory = {};
for (const [role, wallet] of Object.entries({
  centralFeeWallet: market.central,
  abcTreasuryWallet: market.treasuryWallet,
})) {
  const raw = await rpc("eth_call", [{
    to: market.token,
    data: "0x70a08231" + addressWord(wallet),
  }, "latest"]);
  treasuryAbcInventory[role] = {
    wallet,
    balanceAbcAtomic: BigInt(raw).toString(),
  };
}
treasuryAbcInventory.abcTreasuryWallet.nativeBalanceWei = BigInt(
  await rpc("eth_getBalance", [market.treasuryWallet, "latest"]),
).toString();
const transferProbeData = "0xa9059cbb" + addressWord(participant) + word(10n ** 18n);
const [transferGasRaw, priorityFeeRaw, latestGasBlock] = await Promise.all([
  rpc("eth_estimateGas", [{ from: market.treasuryWallet, to: market.token, data: transferProbeData, value: "0x0" }]),
  rpc("eth_maxPriorityFeePerGas", []),
  rpc("eth_getBlockByNumber", ["latest", false]),
]);
if (!latestGasBlock || typeof latestGasBlock.baseFeePerGas !== "string") {
  throw new Error("Latest block base fee unavailable for Treasury ABC transfer gas check");
}
const transferEstimate = BigInt(transferGasRaw);
const transferGasLimit = (transferEstimate * 125n + 99n) / 100n;
const transferBaseFee = BigInt(latestGasBlock.baseFeePerGas);
const transferPriorityFee = BigInt(priorityFeeRaw);
const transferMaxFee = transferBaseFee * 2n + transferPriorityFee;
const transferMaximumGasCost = transferGasLimit * transferMaxFee;
const treasuryNativeBalance = BigInt(treasuryAbcInventory.abcTreasuryWallet.nativeBalanceWei);
const treasuryAbcTransferGasCheck = {
  estimatedGas: transferEstimate.toString(),
  gasLimitWithWorkerBuffer: transferGasLimit.toString(),
  baseFeePerGasWei: transferBaseFee.toString(),
  priorityFeePerGasWei: transferPriorityFee.toString(),
  maxFeePerGasWei: transferMaxFee.toString(),
  maximumGasCostWei: transferMaximumGasCost.toString(),
  nativeBalanceWei: treasuryNativeBalance.toString(),
  canCoverOneTransferAtObservedFees: treasuryNativeBalance >= transferMaximumGasCost,
};
const pending = {
  hookFeesUsdGAtomic: BigInt(pendingFeesRaw).toString(),
  creatorTaxUsdGAtomic: BigInt(pendingCreatorTaxRaw).toString(),
  buybackUsdGAtomic: BigInt(pendingBuybackRaw).toString(),
  feeEscrowClaimableUsdGAtomic: BigInt(feeEscrowClaimableRaw).toString(),
  centralWalletUsdGBalanceAtomic: BigInt(centralUsdGBalanceRaw).toString(),
};

const sqrtPriceX96 = parseWord(slot0, 0);
const tickWord = parseWord(slot0, 1);
const tick = tickWord >= (1n<<255n) ? tickWord-(1n<<256n) : tickWord;
const activeLiquidity = parseWord(liquidity);
if (sqrtPriceX96 <= 0n || activeLiquidity <= 0n) throw new Error("Pool has zero price or active liquidity");
const input = 10n * 10n**6n; // 10 USDG diagnostic simulation; no funds move.
const buy = await quote(participant, false, input);
if (buy.output <= 0n) throw new Error("USDG to ABC quote is zero");
const sell = await quote(market.central, true, buy.output);
if (sell.output <= 0n) throw new Error("ABC to USDG quote is zero");
const depthProbe = await quote(participant, false, input * 2n);
if (depthProbe.output <= 0n) throw new Error("2x USDG depth probe failed");
const minAbc = buy.output * 9900n / 10000n;
const minSell = await quote(market.central, true, minAbc);
if (minSell.output <= 0n) throw new Error("Minimum-output sell simulation failed");
const ethUsdFeed = "0x78f3556b67e17df817d51ef5a990cdaF09e8d3a9";
const usdgUsdFeed = "0x61b7e5650328764b076a108eff5fa7282a1b9ad2";
const [gasPriceRaw, ethFeedDecimalsRaw, usdgFeedDecimalsRaw, ethFeedCode, usdgFeedCode, ethDescriptionRaw, usdgDescriptionRaw, ethRound, usdgRound] = await Promise.all([
  rpc("eth_gasPrice", []),
  rpc("eth_call", [{ to: ethUsdFeed, data: "0x313ce567" }, "latest"]),
  rpc("eth_call", [{ to: usdgUsdFeed, data: "0x313ce567" }, "latest"]),
  rpc("eth_getCode", [ethUsdFeed, "latest"]),
  rpc("eth_getCode", [usdgUsdFeed, "latest"]),
  rpc("eth_call", [{ to: ethUsdFeed, data: "0x7284e416" }, "latest"]),
  rpc("eth_call", [{ to: usdgUsdFeed, data: "0x7284e416" }, "latest"]),
  rpc("eth_call", [{ to: ethUsdFeed, data: "0xfeaf968c" }, "latest"]),
  rpc("eth_call", [{ to: usdgUsdFeed, data: "0xfeaf968c" }, "latest"]),
]);
function decodeAbiString(data) {
  const offset = Number(parseWord(data, 0));
  const length = Number(parseWord(data, offset / 32));
  return Buffer.from(data.slice(2 + offset * 2 + 64, 2 + offset * 2 + 64 + length * 2), "hex").toString("utf8");
}
function signedWord(data, index) {
  const value = parseWord(data, index);
  return value >= (1n << 255n) ? value - (1n << 256n) : value;
}
const ethFeedDecimals = Number(BigInt(ethFeedDecimalsRaw));
const usdgFeedDecimals = Number(BigInt(usdgFeedDecimalsRaw));
if (ethFeedDecimals !== 8 || usdgFeedDecimals !== 8) throw new Error("Unexpected Chainlink feed precision");
for (const code of [ethFeedCode, usdgFeedCode]) if (typeof code !== "string" || code === "0x") throw new Error("Oracle feed has no deployed bytecode");
const ethDescription = decodeAbiString(ethDescriptionRaw);
const usdgDescription = decodeAbiString(usdgDescriptionRaw);
if (ethDescription !== "ETH / USD" || usdgDescription !== "USDG / USD") throw new Error("Unexpected gas-price oracle identity");
const nowSeconds = Math.floor(Date.now() / 1000);
const ethUsd = signedWord(ethRound, 1);
const usdgUsd = signedWord(usdgRound, 1);
const ethUpdatedAt = parseWord(ethRound, 3);
const usdgUpdatedAt = parseWord(usdgRound, 3);
if (ethUsd <= 0n || usdgUsd <= 0n || ethUpdatedAt > BigInt(nowSeconds) || usdgUpdatedAt > BigInt(nowSeconds) ||
    BigInt(nowSeconds) - ethUpdatedAt > 86400n || BigInt(nowSeconds) - usdgUpdatedAt > 86400n) {
  throw new Error("ETH/USD or USDG/USD oracle answer is invalid or stale");
}
const gasPriceWei = BigInt(gasPriceRaw);
const gasUnitsBothLegs = buy.gasEstimate + sell.gasEstimate;
const gasCostWeiWith2xSafety = gasUnitsBothLegs * gasPriceWei * 2n;
const executionCostUsdGAtomic = gasCostWeiWith2xSafety * ethUsd * (10n ** 6n) / ((10n ** 18n) * usdgUsd);

// Rehearse the ABC amount Treasury would need to return so the participant's
// conservative market sale nets the selected 2%-5% return after 1% slippage
// and a 2x gas-cost allowance. Pons quotes include the live 3% hook fee.
const sellGasCostUsdG = (gasUnits) =>
  gasUnits * gasPriceWei * 2n * ethUsd * (10n ** 6n) / ((10n ** 18n) * usdgUsd);
async function requiredAbcForNetTarget(targetNetUsdGAtomic) {
  let low = buy.output;
  let high = low;
  let highQuote;
  for (let attempt = 0; attempt < 12; attempt++) {
    highQuote = await quote(market.central, true, high);
    const conservativeNet = highQuote.output * 9900n / 10000n - sellGasCostUsdG(highQuote.gasEstimate);
    if (conservativeNet >= targetNetUsdGAtomic) break;
    high *= 2n;
  }
  if (!highQuote || highQuote.output * 9900n / 10000n - sellGasCostUsdG(highQuote.gasEstimate) < targetNetUsdGAtomic) {
    throw new Error("Treasury ABC inventory quote could not reach the requested conservative net-return target");
  }
  for (let i = 0; i < 18; i++) {
    const mid = (low + high) / 2n;
    const midQuote = await quote(market.central, true, mid);
    const conservativeNet = midQuote.output * 9900n / 10000n - sellGasCostUsdG(midQuote.gasEstimate);
    if (conservativeNet >= targetNetUsdGAtomic) high = mid;
    else low = mid + 1n;
  }
  const finalQuote = await quote(market.central, true, high);
  const executionCost = sellGasCostUsdG(finalQuote.gasEstimate);
  const minimumGross = finalQuote.output * 9900n / 10000n;
  const minimumNet = minimumGross - executionCost;
  const observedCentralBalance = BigInt(treasuryAbcInventory.centralFeeWallet.balanceAbcAtomic);
  return {
    targetNetUsdGAtomic: targetNetUsdGAtomic.toString(),
    requiredReturnAbcAtomic: high.toString(),
    additionalAbcAboveOriginalPurchase: (high - buy.output).toString(),
    expectedGrossSellUsdGAtomic: finalQuote.output.toString(),
    minimumSellAfter1PercentSlippageUsdGAtomic: minimumGross.toString(),
    estimatedSellExecutionCostUsdGAtomic: executionCost.toString(),
    minimumNetAfterCostsUsdGAtomic: minimumNet.toString(),
    withinObservedCentralWalletBalance: high <= observedCentralBalance,
    observedCentralWalletBalanceAbcAtomic: observedCentralBalance.toString(),
    balanceIsNotAnOwnershipReconciliation: true,
  };
}
const abcReturnTargets = {
  netTwoPercent: await requiredAbcForNetTarget(input * 10200n / 10000n),
  netFivePercent: await requiredAbcForNetTarget(input * 10500n / 10000n),
};
// Match the participant buyback cycle's cost model: Pons buy plus participant
// ABC transfer and central-wallet USDG payout, with a 2x safety multiplier.
// The project cycle does not execute a market sell; that quote is diagnostic only.
const projectCycleGasUnits = buy.gasEstimate + 160_000n;
const projectCycleGasCostWeiWith2xSafety = projectCycleGasUnits * gasPriceWei * 2n;
const projectCycleExecutionCostUsdGAtomic = projectCycleGasCostWeiWith2xSafety * ethUsd * (10n ** 6n) / ((10n ** 18n) * usdgUsd);
const block = await rpc("eth_getBlockByNumber", [blockNumber, false]);
const report = {
  result: "PASS_READ_ONLY_ONLY",
  chainId: chainId.toString(),
  rpcEndpointClass: endpoints.indexOf(endpoint) === 0 ? "official-public" : "public-fallback",
  blockNumber: BigInt(blockNumber).toString(),
  abcTokenLaunchBlockNumber: BigInt(launchBlock).toString(),
  blockTimestamp: block?.timestamp ? new Date(Number(BigInt(block.timestamp))*1000).toISOString() : null,
  decimals: { ABC: abcDecimals, USDG: usdgDecimals },
  pool: {
    poolId: market.poolId, poolManager: market.manager, hook: market.hook,
    stateView: market.stateView, quoter: market.quoter,
    sqrtPriceX96: sqrtPriceX96.toString(), tick: tick.toString(),
    activeLiquidity: activeLiquidity.toString(),
    hookFeeConfiguration: hookConfig,
  treasuryAbcInventory,
  walletExecutionModes: {
    centralAbcTreasury: walletExecutionMode(centralWalletCode),
    abcTreasuryWallet: walletExecutionMode(treasuryWalletCode),
    abcTreasuryEip7702Delegate: eip7702Delegate(treasuryWalletCode),
    centralWalletBytecodePresent: centralWalletCode !== "0x",
    abcTreasuryWalletBytecodePresent: treasuryWalletCode !== "0x",
  },
  treasuryAbcTransferGasCheck,
  feeAccrual: { hookFeeUsdGAtomic: totalHookFee.toString(), creatorTaxUsdGAtomic: totalCreatorTax.toString(), creatorAccruedUsdGAtomic: totalCreatorAccrued.toString(), protocolAccruedUsdGAtomic: totalProtocolAccrued.toString(), hookFeeEventCount: hookFeeLogs.length, poolFeesSweptEventCount: sweepLogs.length, creatorFeeTransfersToTreasuryCount: creatorFeeTransfers.length, actualCreatorUsdGReceivedAtomic: actualCreatorReceived.toString(), centralWalletTransferFlow, pending, sampleTransactions },

  },
  diagnosticInput: { USDG: "10", atomic: input.toString() },
  abcReturnTargets,
  participantAbcBalance,
  buy: { direction: "USDG->ABC", callerContext: "participant", expectedABCAtomic: buy.output.toString(), quoterGasEstimate: buy.gasEstimate.toString() },
  sell: { direction: "ABC->USDG", callerContext: "central-treasury", expectedUSDGAtomic: sell.output.toString(), quoterGasEstimate: sell.gasEstimate.toString() },
  depth: { probedUSDGAtomic: (input*2n).toString(), outputABCAtomic: depthProbe.output.toString() },
  minimumOutput: { slippageBps: 100, minABCAtomic: minAbc.toString(), minUSDGAtomic: minSell.output.toString() },
  projectBuybackCycleExecutionCost: {
    gasUnits: projectCycleGasUnits.toString(),
    gasPriceWei: gasPriceWei.toString(),
    safetyMultiplier: "2x",
    estimatedExecutionCostUsdGAtomic: projectCycleExecutionCostUsdGAtomic.toString(),
  },
  marketRoundTripExecutionCostDiagnostic: {
    ethGasPriceWei: gasPriceWei.toString(),
    ethUsd: { answer: ethUsd.toString(), decimals: ethFeedDecimals, updatedAt: ethUpdatedAt.toString() },
    usdgUsd: { answer: usdgUsd.toString(), decimals: usdgFeedDecimals, updatedAt: usdgUpdatedAt.toString() },
    combinedQuoterGasEstimate: gasUnitsBothLegs.toString(),
    safetyMultiplier: "2x",
    estimatedExecutionCostUsdGAtomic: executionCostUsdGAtomic.toString(),
  },
  transactionMethodsUsed: ["eth_chainId","eth_call","eth_getCode","eth_blockNumber","eth_getBlockByNumber"],
  signingBroadcastOrTransfer: false,
};
console.log(JSON.stringify(report, null, 2));
