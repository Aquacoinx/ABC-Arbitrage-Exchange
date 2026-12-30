import { createSettlementVerifier } from "../src/application/settlement-verifier.js";
import { createPonsV4ReadOnlyProvider, createRobinhoodRpcTransport } from "../src/application/pons-v4-readonly-provider.js";
import { ABC_PONS_V4_MARKET as market } from "../src/application/abc-pons-v4-market.js";

const purchaseTxHash = process.env.ABC_VERIFY_PURCHASE_TX_HASH ?? "";
const participantWallet = process.env.ABC_VERIFY_PURCHASE_WALLET ?? "";
const rpcUrl = process.env.ABC_ROBINHOOD_RPC_URL ?? "https://rpc.mainnet.chain.robinhood.com";
if (!/^0x[0-9a-f]{64}$/i.test(purchaseTxHash)) throw new Error("ABC_VERIFY_PURCHASE_TX_HASH must be a transaction hash");
if (!/^0x[0-9a-f]{40}$/i.test(participantWallet)) throw new Error("ABC_VERIFY_PURCHASE_WALLET must be an EVM address");

const rpc = createRobinhoodRpcTransport(rpcUrl);
const verified = await createSettlementVerifier(rpc).verifyParticipantPurchase({
  participantWallet, purchaseTxHash, maximumPurchaseCostUsdGAtomic: 100_000_000n,
});
const configuration = {
  chainId: market.chainId, protocolVersion: "UNISWAP_V4_PONS_HOOK", poolType: "UNISWAP_V4_SINGLETON",
  tokenAddress: market.tokenAddress, poolAddress: market.poolManagerAddress, poolId: market.poolId,
  hookAddress: market.hookAddress, quoteAssetAddress: market.quoteAssetAddress,
  tokenDecimals: market.expectedTokenDecimals, quoteAssetDecimals: market.expectedQuoteDecimals,
};
const evidence = await createPonsV4ReadOnlyProvider(rpc).readCycleEvidence(
  configuration, verified.purchaseCostUsdGAtomic, participantWallet, verified.abcAcquiredAtomic,
);
const fees = evidence.hookFeeConfiguration;
const now = Date.now();
if (evidence.source !== "PONS_FAMILY" || evidence.chainId !== 4663 ||
    evidence.poolIdentityVerified !== true || evidence.poolId.toLowerCase() !== market.poolId ||
    evidence.tokenAddress.toLowerCase() !== market.tokenAddress ||
    evidence.quoteAssetAddress.toLowerCase() !== market.quoteAssetAddress ||
    evidence.poolAddress.toLowerCase() !== market.poolManagerAddress ||
    evidence.hookAddress.toLowerCase() !== market.hookAddress ||
    evidence.tokenDecimals !== 18 || evidence.quoteAssetDecimals !== 6 ||
    evidence.inputUsdGAtomic !== verified.purchaseCostUsdGAtomic ||
    evidence.expectedAbcOutputAtomic !== verified.abcAcquiredAtomic ||
    evidence.minimumAbcOutputAtomic <= 0n ||
    evidence.minimumAbcOutputAtomic > evidence.expectedAbcOutputAtomic ||
    evidence.expectedUsdGReturnAtomic <= 0n ||
    evidence.minimumUsdGReturnAtomic <= 0n ||
    evidence.minimumUsdGReturnAtomic > evidence.expectedUsdGReturnAtomic ||
    evidence.executionCostsUsdGAtomic <= 0n ||
    evidence.availableDepthUsdGAtomic < verified.purchaseCostUsdGAtomic * 2n ||
    evidence.priceImpactBps < 0n || evidence.priceImpactBps > 300n ||
    evidence.observedAtMs > now || now - evidence.observedAtMs > 5_000 ||
    evidence.expiresAtMs <= now || !fees ||
    fees.creatorTaxBps !== 200 || fees.protocolFeeShareBps !== 3000 ||
    fees.hookFeeBps !== 100 || fees.creatorFeeBps !== 270 ||
    fees.protocolFeeBps !== 30 || fees.buybackBurnBps !== 5000 ||
    fees.maxInternalPriceImpactBps !== 300 || fees.buybackEnabled !== false) {
  throw new Error("Live purchase-to-buyback quote evidence failed the approved ABC policy");
}
console.log(JSON.stringify({
  result: "PASS_READ_ONLY_PARTICIPANT_BUYBACK_QUOTE_REHEARSAL",
  purchaseTxHash: verified.purchaseTxHash,
  participantWallet: participantWallet.toLowerCase(),
  purchaseBlockNumber: verified.purchaseBlockNumber.toString(),
  purchaseCostUsdGAtomic: verified.purchaseCostUsdGAtomic.toString(),
  abcAcquiredAtomic: verified.abcAcquiredAtomic.toString(),
  liveSellbackUsdGAtomic: evidence.expectedUsdGReturnAtomic.toString(),
  minimumSellbackUsdGAtomic: evidence.minimumUsdGReturnAtomic.toString(),
  executionCostsUsdGAtomic: evidence.executionCostsUsdGAtomic.toString(),
  availableDepthUsdGAtomic: evidence.availableDepthUsdGAtomic.toString(),
  centralTreasuryUsdGBalanceAtomic: evidence.treasuryBalanceUsdGAtomic.toString(),
  priceImpactBps: evidence.priceImpactBps.toString(),
  poolId: evidence.poolId,
  observedAt: new Date(evidence.observedAtMs).toISOString(),
  expiresAt: new Date(evidence.expiresAtMs).toISOString(),
  writesPerformed: false,
  transactionsBroadcast: false,
}, null, 2));
