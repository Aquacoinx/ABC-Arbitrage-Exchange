import { createSettlementVerifier } from "../src/application/settlement-verifier.js";
import { createRobinhoodRpcTransport } from "../src/application/pons-v4-readonly-provider.js";

const purchaseTxHash = process.env.ABC_VERIFY_PURCHASE_TX_HASH ?? "";
const participantWallet = process.env.ABC_VERIFY_PURCHASE_WALLET ?? "";
const rpcUrl = process.env.ABC_ROBINHOOD_RPC_URL ?? "https://rpc.mainnet.chain.robinhood.com";

if (!/^0x[0-9a-f]{64}$/i.test(purchaseTxHash)) {
  throw new Error("ABC_VERIFY_PURCHASE_TX_HASH must be a transaction hash");
}
if (!/^0x[0-9a-f]{40}$/i.test(participantWallet)) {
  throw new Error("ABC_VERIFY_PURCHASE_WALLET must be an EVM address");
}

const verifier = createSettlementVerifier(createRobinhoodRpcTransport(rpcUrl));
const verified = await verifier.verifyParticipantPurchase({
  participantWallet,
  purchaseTxHash,
  maximumPurchaseCostUsdGAtomic: 100_000_000n,
});

console.log(JSON.stringify({
  result: "PASS_READ_ONLY_PURCHASE_VERIFICATION",
  purchaseTxHash: verified.purchaseTxHash,
  participantWallet: participantWallet.toLowerCase(),
  purchaseBlockNumber: verified.purchaseBlockNumber.toString(),
  purchaseBlockTimestamp: new Date(verified.purchaseBlockTimestamp * 1_000).toISOString(),
  purchaseCostUsdGAtomic: verified.purchaseCostUsdGAtomic.toString(),
  abcAcquiredAtomic: verified.abcAcquiredAtomic.toString(),
  purchaseGasCostWei: verified.purchaseGasCostWei.toString(),
  purchaseExecutionCostUsdGAtomic: verified.purchaseExecutionCostUsdGAtomic.toString(),
  writesPerformed: false,
  transactionsBroadcast: false,
}, null, 2));
