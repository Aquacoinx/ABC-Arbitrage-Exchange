const market = {
  chainId: 4663,
  token: "0x31f557aaa9d3190501f7e55b8c6638e02dbd7fa2",
  usdg: "0x5fc5360d0400a0fd4f2af552add042d716f1d168",
  central: "0x7d2fdbd9d99287c866f97fa161469ce828f52dfa",
  poolId: "0xd37ed2da511a5254d49980ffc7ed2337b02e6bb5a79588d4838cd1a05fb3361a",
  manager: "0x8366a39cc670b4001a1121b8f6a443a643e40951",
  stateView: "0xf3334192d15450cdd385c8b70e03f9a6bd9e673b",
  quoter: "0x8dc178efb8111bb0973dd9d722ebeff267c98f94",
  hook: "0xb496109611aafb4f4b3792fff19f7bc80e5d65cc",
  factory: "0xeac1ebbac47a044efcfd82bd337c0e23ad59d7a0",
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
  for (const url of (endpoint ? [endpoint] : endpoints)) {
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
    } catch (error) { last = error; }
  }
  throw new Error("All read-only Robinhood RPC endpoints failed for " + method + ": " + String(last));
}
const word = (n) => BigInt(n).toString(16).padStart(64, "0");
const addressWord = (a) => a.slice(2).toLowerCase().padStart(64, "0");
const parseWord = (data, index=0) => BigInt("0x" + data.slice(2 + index*64, 2 + (index+1)*64));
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
const [abcDecimalsRaw, usdgDecimalsRaw, managerCode, stateViewCode, quoterCode, hookCode, abcCode, usdgCode, slot0, liquidity, hookConfigRaw, factoryFeePolicyRaw, blockNumber] = await Promise.all([
  rpc("eth_call", [{ to: market.token, data: "0x313ce567" }, "latest"]),
  rpc("eth_call", [{ to: market.usdg, data: "0x313ce567" }, "latest"]),
  rpc("eth_getCode", [market.manager, "latest"]),
  rpc("eth_getCode", [market.stateView, "latest"]),
  rpc("eth_getCode", [market.quoter, "latest"]),
  rpc("eth_getCode", [market.hook, "latest"]),
  rpc("eth_getCode", [market.token, "latest"]),
  rpc("eth_getCode", [market.usdg, "latest"]),
  rpc("eth_call", [{ to: market.stateView, data: "0xc815641c" + market.poolId.slice(2) }, "latest"]),
  rpc("eth_call", [{ to: market.stateView, data: "0xfa6793d5" + market.poolId.slice(2) }, "latest"]),
  rpc("eth_call", [{ to: market.hook, data: "0xad091230" + market.poolId.slice(2) }, "latest"]),
  rpc("eth_call", [{ to: market.factory, data: "0x470ef5fc" + addressWord(market.token) }, "latest"]),
  rpc("eth_blockNumber", []),
]);
const abcDecimals = Number(BigInt(abcDecimalsRaw));
const usdgDecimals = Number(BigInt(usdgDecimalsRaw));
if (abcDecimals !== 18 || usdgDecimals !== 6) throw new Error("Decimals mismatch: ABC=" + abcDecimals + ", USDG=" + usdgDecimals);
for (const [name, code] of Object.entries({managerCode,stateViewCode,quoterCode,hookCode,abcCode,usdgCode})) {
  if (typeof code !== "string" || code === "0x" || !/^0x[0-9a-f]+$/i.test(code)) throw new Error("No deployed bytecode: " + name);
}
if (typeof slot0 !== "string" || !/^0x[0-9a-f]{256}$/i.test(slot0)) throw new Error("Invalid StateView slot0 response");
if (typeof liquidity !== "string" || !/^0x[0-9a-f]{64}$/i.test(liquidity)) throw new Error("Invalid StateView liquidity response");
const hookConfigProbe = { length: typeof hookConfigRaw === "string" ? hookConfigRaw.length : -1, words: typeof hookConfigRaw === "string" && /^0x[0-9a-f]+$/i.test(hookConfigRaw) ? Array.from({length:(hookConfigRaw.length-2)/64},(_,i)=>parseWord(hookConfigRaw,i).toString()) : [] };
const factoryFeePolicyProbe = { length: typeof factoryFeePolicyRaw === "string" ? factoryFeePolicyRaw.length : -1, words: typeof factoryFeePolicyRaw === "string" && /^0x[0-9a-f]+$/i.test(factoryFeePolicyRaw) ? Array.from({length:(factoryFeePolicyRaw.length-2)/64},(_,i)=>parseWord(factoryFeePolicyRaw,i).toString()) : [] };
let hookConfig = null;
if (typeof hookConfigRaw === "string" && /^0x[0-9a-f]{768}$/i.test(hookConfigRaw)) hookConfig = {
  memecoin: "0x" + hookConfigRaw.slice(2 + 24, 2 + 64),
  quoteToken: "0x" + hookConfigRaw.slice(2 + 64 + 24, 2 + 128),
  memecoinIsCurrency0: parseWord(hookConfigRaw, 2) === 1n,
  registered: parseWord(hookConfigRaw, 3) === 1n,
  creator: "0x" + hookConfigRaw.slice(2 + 4*64 + 24, 2 + 5*64),
  protocolRecipient: "0x" + hookConfigRaw.slice(2 + 5*64 + 24, 2 + 6*64),
  creatorTaxBps: parseWord(hookConfigRaw, 6).toString(),
  protocolFeeShareBps: parseWord(hookConfigRaw, 7).toString(),
  buybackBurnBps: parseWord(hookConfigRaw, 8).toString(),
  hookFeeBps: parseWord(hookConfigRaw, 9).toString(),
  maxInternalPriceImpactBps: parseWord(hookConfigRaw, 10).toString(),
  buybackEnabled: parseWord(hookConfigRaw, 11) === 1n,
};
if (hookConfig && (hookConfig.memecoin.toLowerCase() !== market.token.toLowerCase() ||
    hookConfig.quoteToken.toLowerCase() !== market.usdg.toLowerCase() ||
    !hookConfig.registered || !hookConfig.memecoinIsCurrency0 ||
    hookConfig.creator.toLowerCase() !== market.central.toLowerCase() ||
    /^0x0{40}$/i.test(hookConfig.protocolRecipient))) {
  throw new Error("Pons hook launch configuration does not match ABC/USDG treasury identity");
}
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
const block = await rpc("eth_getBlockByNumber", [blockNumber, false]);
const report = {
  result: "PASS_READ_ONLY_ONLY",
  chainId: chainId.toString(),
  rpcEndpointClass: endpoints.indexOf(endpoint) === 0 ? "official-public" : "public-fallback",
  blockNumber: BigInt(blockNumber).toString(),
  blockTimestamp: block?.timestamp ? new Date(Number(BigInt(block.timestamp))*1000).toISOString() : null,
  decimals: { ABC: abcDecimals, USDG: usdgDecimals },
  pool: {
    poolId: market.poolId, poolManager: market.manager, hook: market.hook,
    stateView: market.stateView, quoter: market.quoter,
    sqrtPriceX96: sqrtPriceX96.toString(), tick: tick.toString(),
    activeLiquidity: activeLiquidity.toString(),
    hookFeeConfiguration: hookConfig, hookConfigProbe, factoryFeePolicyProbe,
  },
  diagnosticInput: { USDG: "10", atomic: input.toString() },
  buy: { direction: "USDG->ABC", callerContext: "participant", expectedABCAtomic: buy.output.toString(), quoterGasEstimate: buy.gasEstimate.toString() },
  sell: { direction: "ABC->USDG", callerContext: "central-treasury", expectedUSDGAtomic: sell.output.toString(), quoterGasEstimate: sell.gasEstimate.toString() },
  depth: { probedUSDGAtomic: (input*2n).toString(), outputABCAtomic: depthProbe.output.toString() },
  minimumOutput: { slippageBps: 100, minABCAtomic: minAbc.toString(), minUSDGAtomic: minSell.output.toString() },
  executionCostDiagnostic: {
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
