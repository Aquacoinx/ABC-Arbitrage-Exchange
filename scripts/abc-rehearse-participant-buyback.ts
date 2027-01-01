import { createSettlementVerifier } from "../src/application/settlement-verifier.js";
import { createPonsV4ReadOnlyProvider, createRobinhoodRpcTransport } from "../src/application/pons-v4-readonly-provider.js";
import { ABC_PONS_V4_MARKET as market } from "../src/application/abc-pons-v4-market.js";

const purchaseTxHash = process.env.ABC_VERIFY_PURCHASE_TX_HASH ?? "";
const participantWallet = process.env.ABC_VERIFY_PURCHASE_WALLET ?? "";
const rpcUrl = process.env.ABC_ROBINHOOD_RPC_URL ?? "https://rpc.mainnet.chain.robinhood.com";
if (!/^0x[0-9a-f]{64}$/i.test(purchaseTxHash)) throw new Error("ABC_VERIFY_PURCHASE_TX_HASH must be a transaction hash");
if (!/^0x[0-9a-f]{40}$/i.test(participantWallet)) throw new Error("ABC_VERIFY_PURCHASE_WALLET must be an EVM address");

function safeError(error: unknown): string {
  const message = error instanceof Error ? error.message : "Unknown read-only rehearsal error";
  return message.replace(/https?:\/\/\S+/gi, "[RPC endpoint redacted]")
    .replace(/(Bearer\s+)\S+/gi, "$1[redacted]")
    .slice(0, 240);
}
function reportFailure(stage: string, error: unknown): never {
  console.error(JSON.stringify({
    result: "FAIL_READ_ONLY_PARTICIPANT_BUYBACK_QUOTE_REHEARSAL",
    stage,
    error: safeError(error),
    writesPerformed: false,
    transactionsBroadcast: false,
  }, null, 2));
  process.exitCode = 1;
  throw new Error("Read-only quote rehearsal stopped at " + stage);
}

const rpc = createRobinhoodRpcTransport(rpcUrl);
let verified;
try {
  verified = await createSettlementVerifier(rpc).verifyParticipantPurchase({
    participantWallet, purchaseTxHash, maximumPurchaseCostUsdGAtomic: 100_000_000n,
  });
} catch (error) {
  reportFailure("purchase_transaction_verification", error);
}
const configuration = {
  chainId: market.chainId, protocolVersion: "UNISWAP_V4_PONS_HOOK", poolType: "UNISWAP_V4_SINGLETON",
  tokenAddress: market.tokenAddress, poolAddress: market.poolManagerAddress, poolId: market.poolId,
  hookAddress: market.hookAddress, quoteAssetAddress: market.quoteAssetAddress,
  tokenDecimals: market.expectedTokenDecimals, quoteAssetDecimals: market.expectedQuoteDecimals,
};
let evidence;
try {
  evidence = await createPonsV4ReadOnlyProvider(rpc).readCycleEvidence(
    configuration, verified.purchaseCostUsdGAtomic, participantWallet, verified.abcAcquiredAtomic,
  );
} catch (error) {
  reportFailure("live_pool_quote_and_execution_cost_reads", error);
}
const fees = evidence.hookFeeConfiguration;
const now = Date.now();
const checks = [
  ["source", evidence.source === "PONS_FAMILY", evidence.source, "PONS_FAMILY"],
  ["chain_id", evidence.chainId === 4663, evidence.chainId, 4663],
  ["pool_identity_verified", evidence.poolIdentityVerified === true, evidence.poolIdentityVerified, true],
  ["pool_id", evidence.poolId.toLowerCase() === market.poolId, evidence.poolId, market.poolId],
  ["abc_token_address", evidence.tokenAddress.toLowerCase() === market.tokenAddress, evidence.tokenAddress, market.tokenAddress],
  ["usdg_token_address", evidence.quoteAssetAddress.toLowerCase() === market.quoteAssetAddress, evidence.quoteAssetAddress, market.quoteAssetAddress],
  ["pool_manager_address", evidence.poolAddress.toLowerCase() === market.poolManagerAddress, evidence.poolAddress, market.poolManagerAddress],
  ["hook_address", evidence.hookAddress.toLowerCase() === market.hookAddress, evidence.hookAddress, market.hookAddress],
  ["abc_decimals", evidence.tokenDecimals === 18, evidence.tokenDecimals, 18],
  ["usdg_decimals", evidence.quoteAssetDecimals === 6, evidence.quoteAssetDecimals, 6],
  ["input_matches_verified_purchase", evidence.inputUsdGAtomic === verified.purchaseCostUsdGAtomic, evidence.inputUsdGAtomic.toString(), verified.purchaseCostUsdGAtomic.toString()],
  ["abc_output_matches_verified_purchase", evidence.expectedAbcOutputAtomic === verified.abcAcquiredAtomic, evidence.expectedAbcOutputAtomic.toString(), verified.abcAcquiredAtomic.toString()],
  ["minimum_abc_output_positive", evidence.minimumAbcOutputAtomic > 0n, evidence.minimumAbcOutputAtomic.toString(), "> 0"],
  ["minimum_abc_not_above_expected", evidence.minimumAbcOutputAtomic <= evidence.expectedAbcOutputAtomic, evidence.minimumAbcOutputAtomic.toString(), "<= " + evidence.expectedAbcOutputAtomic.toString()],
  ["expected_usdg_return_positive", evidence.expectedUsdGReturnAtomic > 0n, evidence.expectedUsdGReturnAtomic.toString(), "> 0"],
  ["minimum_usdg_return_positive", evidence.minimumUsdGReturnAtomic > 0n, evidence.minimumUsdGReturnAtomic.toString(), "> 0"],
  ["minimum_usdg_not_above_expected", evidence.minimumUsdGReturnAtomic <= evidence.expectedUsdGReturnAtomic, evidence.minimumUsdGReturnAtomic.toString(), "<= " + evidence.expectedUsdGReturnAtomic.toString()],
  ["execution_cost_positive", evidence.executionCostsUsdGAtomic > 0n, evidence.executionCostsUsdGAtomic.toString(), "> 0"],
  ["minimum_two_x_depth", evidence.availableDepthUsdGAtomic >= verified.purchaseCostUsdGAtomic * 2n, evidence.availableDepthUsdGAtomic.toString(), ">= " + (verified.purchaseCostUsdGAtomic * 2n).toString()],
  ["price_impact_nonnegative", evidence.priceImpactBps >= 0n, evidence.priceImpactBps.toString(), ">= 0"],
  ["price_impact_within_300_bps", evidence.priceImpactBps <= 300n, evidence.priceImpactBps.toString(), "<= 300"],
  ["evidence_not_future_dated", evidence.observedAtMs <= now, new Date(evidence.observedAtMs).toISOString(), "<= " + new Date(now).toISOString()],
  ["evidence_age_within_5_seconds", now - evidence.observedAtMs <= 5_000, String(now - evidence.observedAtMs) + " ms", "<= 5000 ms"],
  ["evidence_not_expired", evidence.expiresAtMs > now, new Date(evidence.expiresAtMs).toISOString(), "> " + new Date(now).toISOString()],
  ["hook_fee_configuration_present", !!fees, !!fees, true],
  ["creator_tax_bps", fees?.creatorTaxBps === 200, fees?.creatorTaxBps ?? null, 200],
  ["protocol_fee_share_bps", fees?.protocolFeeShareBps === 3000, fees?.protocolFeeShareBps ?? null, 3000],
  ["hook_fee_bps", fees?.hookFeeBps === 100, fees?.hookFeeBps ?? null, 100],
  ["creator_fee_bps", fees?.creatorFeeBps === 270, fees?.creatorFeeBps ?? null, 270],
  ["protocol_fee_bps", fees?.protocolFeeBps === 30, fees?.protocolFeeBps ?? null, 30],
  ["buyback_burn_bps", fees?.buybackBurnBps === 5000, fees?.buybackBurnBps ?? null, 5000],
  ["max_internal_price_impact_bps", fees?.maxInternalPriceImpactBps === 300, fees?.maxInternalPriceImpactBps ?? null, 300],
  ["buyback_enabled_flag", fees?.buybackEnabled === false, fees?.buybackEnabled ?? null, false],
];
const failed = checks.filter(([, passed]) => !passed).map(([name, , actual, expected]) => ({ name, actual, expected }));
const output = {
  result: failed.length ? "FAIL_READ_ONLY_PARTICIPANT_BUYBACK_QUOTE_REHEARSAL" : "PASS_READ_ONLY_PARTICIPANT_BUYBACK_QUOTE_REHEARSAL",
  purchaseTxHash: verified.purchaseTxHash,
  participantWallet: participantWallet.toLowerCase(),
  purchaseBlockNumber: verified.purchaseBlockNumber.toString(),
  purchaseCostUsdGAtomic: verified.purchaseCostUsdGAtomic.toString(),
  abcAcquiredAtomic: verified.abcAcquiredAtomic.toString(),
  liveSellbackUsdGAtomic: evidence.expectedUsdGReturnAtomic.toString(),
  minimumSellbackUsdGAtomic: evidence.minimumUsdGReturnAtomic.toString(),
  executionCostsUsdGAtomic: evidence.executionCostsUsdGAtomic.toString(),
  availableDepthUsdGAtomic: evidence.availableDepthUsdGAtomic.toString(),
  priceImpactBps: evidence.priceImpactBps.toString(),
  poolId: evidence.poolId,
  observedAt: new Date(evidence.observedAtMs).toISOString(),
  expiresAt: new Date(evidence.expiresAtMs).toISOString(),
  checksPassed: checks.length - failed.length,
  checksTotal: checks.length,
  failedChecks: failed,
  writesPerformed: false,
  transactionsBroadcast: false,
};
console.log(JSON.stringify(output, null, 2));
if (failed.length) process.exitCode = 1;
