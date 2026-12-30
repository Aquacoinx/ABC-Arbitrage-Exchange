import { ABC_PONS_V4_MARKET as market } from "../src/application/abc-pons-v4-market.js";
import { createPonsV4ReadOnlyProvider, createRobinhoodRpcTransport } from "../src/application/pons-v4-readonly-provider.js";
import { encodeAbcPurchaseCalldata } from "../src/application/pons-v4-purchase-calldata.js";

const wallet = process.env.ABC_VERIFY_PURCHASE_WALLET ?? "";
const rpcUrl = process.env.ABC_ROBINHOOD_RPC_URL ?? "https://rpc.mainnet.chain.robinhood.com";
if (!/^0x[0-9a-f]{40}$/i.test(wallet)) throw new Error("ABC_VERIFY_PURCHASE_WALLET must be an EVM address");

const rpc = createRobinhoodRpcTransport(rpcUrl);
const chainId = BigInt(String(await rpc("eth_chainId", [])));
if (chainId !== 4663n) throw new Error("Pons purchase preparation RPC is not Robinhood Chain 4663");

const configuration = {
  chainId: market.chainId,
  protocolVersion: "UNISWAP_V4_PONS_HOOK",
  poolType: "UNISWAP_V4_SINGLETON",
  tokenAddress: market.tokenAddress,
  poolAddress: market.poolManagerAddress,
  poolId: market.poolId,
  hookAddress: market.hookAddress,
  quoteAssetAddress: market.quoteAssetAddress,
  tokenDecimals: market.expectedTokenDecimals,
  quoteAssetDecimals: market.expectedQuoteDecimals,
};
const amountUsdGAtomic = 1_650_000n; // Same 1.65 USDG size as the verified participant purchase.
const now = Date.now();
const evidence = await createPonsV4ReadOnlyProvider(rpc).readCycleEvidence(
  configuration,
  amountUsdGAtomic,
  wallet,
);
const fees = evidence.hookFeeConfiguration;
if (!evidence.poolIdentityVerified ||
    evidence.expectedAbcOutputAtomic <= 0n ||
    evidence.minimumAbcOutputAtomic <= 0n ||
    evidence.minimumAbcOutputAtomic > evidence.expectedAbcOutputAtomic ||
    evidence.expectedUsdGReturnAtomic <= 0n ||
    evidence.minimumUsdGReturnAtomic <= 0n ||
    evidence.executionCostsUsdGAtomic <= 0n ||
    evidence.availableDepthUsdGAtomic < amountUsdGAtomic * 2n ||
    evidence.priceImpactBps < 0n || evidence.priceImpactBps > 300n ||
    evidence.observedAtMs > now || now - evidence.observedAtMs > 5_000 ||
    evidence.expiresAtMs <= now ||
    !fees || fees.creatorTaxBps !== 200 || fees.protocolFeeShareBps !== 3000 ||
    fees.hookFeeBps !== 100 || fees.creatorFeeBps !== 270 ||
    fees.protocolFeeBps !== 30 || fees.buybackEnabled) {
  throw new Error("Live Pons quote evidence failed the approved ABC/USDG purchase policy");
}

const deadlineSeconds = BigInt(Math.floor(now / 1_000) + 600);
const transaction = encodeAbcPurchaseCalldata({
  amountInUsdGAtomic: amountUsdGAtomic,
  minimumAbcOutputAtomic: evidence.minimumAbcOutputAtomic,
  deadlineSeconds,
});
if (transaction.to.toLowerCase() !== market.universalRouterAddress.toLowerCase() ||
    transaction.value !== "0x0" ||
    !transaction.data.toLowerCase().startsWith("0x3593564c")) {
  throw new Error("Prepared ABC purchase is not the configured zero-value Universal Router v4 command");
}

const addressWord = (address: string) => address.slice(2).toLowerCase().padStart(64, "0");
const parseWord = (data: string, index = 0) => BigInt("0x" + data.slice(2 + index * 64, 2 + (index + 1) * 64));
const erc20AllowanceRaw = await rpc("eth_call", [{
  to: market.quoteAssetAddress,
  data: "0xdd62ed3e" + addressWord(wallet) + addressWord(market.permit2Address),
}, "latest"]);
const permit2AllowanceRaw = await rpc("eth_call", [{
  to: market.permit2Address,
  data: "0x927da105" + addressWord(wallet) + addressWord(market.quoteAssetAddress) + addressWord(market.universalRouterAddress),
}, "latest"]);
if (typeof erc20AllowanceRaw !== "string" || !/^0x[0-9a-f]{64}$/i.test(erc20AllowanceRaw) ||
    typeof permit2AllowanceRaw !== "string" || !/^0x[0-9a-f]{192}$/i.test(permit2AllowanceRaw)) {
  throw new Error("Could not read the participant USDG/Permit2 allowance state");
}
const erc20Allowance = BigInt(erc20AllowanceRaw);
const permit2Amount = parseWord(permit2AllowanceRaw, 0);
const permit2Expiration = parseWord(permit2AllowanceRaw, 1);
const nowSeconds = BigInt(Math.floor(Date.now() / 1_000));
const approvalsSufficient = erc20Allowance >= amountUsdGAtomic &&
  permit2Amount >= amountUsdGAtomic && permit2Expiration >= nowSeconds + 60n;

let routerSimulation = "SKIPPED_APPROVAL_REQUIRED";
if (approvalsSufficient) {
  await rpc("eth_call", [{
    from: wallet,
    to: transaction.to,
    data: transaction.data,
    value: "0x0",
  }, "latest"]);
  routerSimulation = "PASS_READ_ONLY_ETH_CALL";
}

console.log(JSON.stringify({
  result: "PASS_READ_ONLY_PONS_PURCHASE_PREPARATION",
  chainId: chainId.toString(),
  participantWallet: wallet.toLowerCase(),
  poolId: evidence.poolId,
  hook: evidence.hookAddress,
  amountInUsdGAtomic: amountUsdGAtomic.toString(),
  expectedAbcOutputAtomic: evidence.expectedAbcOutputAtomic.toString(),
  minimumAbcOutputAtomic: evidence.minimumAbcOutputAtomic.toString(),
  expectedUsdGReturnAtomic: evidence.expectedUsdGReturnAtomic.toString(),
  minimumUsdGReturnAtomic: evidence.minimumUsdGReturnAtomic.toString(),
  executionCostsUsdGAtomic: evidence.executionCostsUsdGAtomic.toString(),
  priceImpactBps: evidence.priceImpactBps.toString(),
  quoteExpiresAt: new Date(evidence.expiresAtMs).toISOString(),
  router: transaction.to,
  selector: transaction.data.slice(0, 10),
  erc20AllowanceUsdGAtomic: erc20Allowance.toString(),
  permit2AllowanceUsdGAtomic: permit2Amount.toString(),
  permit2Expiration: permit2Expiration.toString(),
  approvalsSufficient,
  routerSimulation,
  writesPerformed: false,
  transactionsBroadcast: false,
}, null, 2));
