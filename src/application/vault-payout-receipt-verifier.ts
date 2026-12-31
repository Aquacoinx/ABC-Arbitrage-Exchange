import { decodeFunctionData, keccak256, toHex, type Hex } from "viem";
import type { RpcTransport } from "./pons-v4-readonly-provider.js";
import type { ExecutionRequest } from "./execution-controller.js";
import { ABC_RECIPIENT_TREASURY_VAULT_ABI } from "./treasury-vault-call.js";
import { ABC_PONS_V4_MARKET as market } from "./abc-pons-v4-market.js";
import { gasCostWei, readGasCostUsdGAtomic } from "./settlement-verifier.js";

const HASH = /^0x[0-9a-f]{64}$/i;
const ADDRESS = /^0x[0-9a-f]{40}$/i;
const PAYOUT_EVENT = keccak256(toHex("PayoutExecuted(bytes32,uint256,address,uint256)"));
const TRANSFER_EVENT = keccak256(toHex("Transfer(address,address,uint256)"));

interface RpcLog { address: string; topics: string[]; data: string; logIndex: string; }
interface Receipt {
  transactionHash: string; blockNumber: string; blockHash: string; status: string;
  from: string; to: string | null; gasUsed: string; effectiveGasPrice?: string;
  transactionIndex: string; logs: RpcLog[];
}
interface Transaction {
  hash: string; from: string; to: string | null; input: string; value: string;
  nonce: string; chainId?: string; gas?: string; maxFeePerGas?: string;
  maxPriorityFeePerGas?: string;
}
interface Block { number: string; hash: string; timestamp: string; }

export interface VerifiedVaultPayoutReceipt {
  transactionHash: string;
  status: "FINALIZED_SUCCESS";
  chainId: 4663;
  executor: string;
  vault: string;
  recipient: string;
  amountUsdGAtomic: string;
  payoutId: Hex;
  nonce: string;
  payoutTxHash: string;
  payoutLogIndex: number;
  payoutAmountUsdGAtomic: bigint;
  payoutGasCostWei: bigint;
  payoutExecutionCostUsdGAtomic: bigint;
  payoutBlockNumber: bigint;
  payoutBlockTimestamp: number;
  blockNumber: string;
  blockHash: string;
  blockTimestamp: string;
  confirmations: string;
  gasUsed: string;
  effectiveGasPriceWei: string;
}

function addressTopic(topic: string): string {
  if (!/^0x[0-9a-f]{64}$/i.test(topic)) throw new Error("Malformed event address topic");
  return "0x" + topic.slice(-40).toLowerCase();
}

/** Verifies exact participant ABC return, vault call, payout event, USDG transfer and finality. */
export function createVaultPayoutReceiptVerifier(
  rpc: RpcTransport,
  expectedExecutor: string,
  expectedVault: string,
) {
  if (!ADDRESS.test(expectedExecutor) || !ADDRESS.test(expectedVault)) {
    throw new Error("Invalid vault executor or address");
  }
  return {
    async verify(input: {
      transactionHash: string;
      request: ExecutionRequest;
      participantReturn: {
        transactionHash: string;
        blockNumber: bigint;
        participantWallet: string;
        amountAbcAtomic: bigint;
      };
    }): Promise<VerifiedVaultPayoutReceipt> {
      const hash = input.transactionHash;
      if (!HASH.test(hash) || input.request.chainId !== 4663) {
        throw new Error("Invalid payout hash or chain");
      }
      if (input.request.to.toLowerCase() !== expectedVault.toLowerCase()) {
        throw new Error("Payout target is not the configured vault");
      }
      if (!HASH.test(input.participantReturn.transactionHash) ||
          !ADDRESS.test(input.participantReturn.participantWallet) ||
          input.participantReturn.amountAbcAtomic <= 0n ||
          input.participantReturn.blockNumber <= 0n) {
        throw new Error("Participant ABC return evidence is invalid");
      }
      const [chainRaw, receiptRaw, txRaw, finalizedRaw, returnReceiptRaw, returnTxRaw, returnBlockRaw] =
        await Promise.all([
          rpc("eth_chainId", []),
          rpc("eth_getTransactionReceipt", [hash]),
          rpc("eth_getTransactionByHash", [hash]),
          rpc("eth_getBlockByNumber", ["finalized", false]),
          rpc("eth_getTransactionReceipt", [input.participantReturn.transactionHash]),
          rpc("eth_getTransactionByHash", [input.participantReturn.transactionHash]),
          rpc("eth_getBlockByNumber", ["0x" + input.participantReturn.blockNumber.toString(16), false]),
        ]);
      if (BigInt(String(chainRaw)) !== 4663n) throw new Error("Payout RPC is not Robinhood Chain");
      if (!receiptRaw || typeof receiptRaw !== "object" ||
          !txRaw || typeof txRaw !== "object" ||
          !finalizedRaw || typeof finalizedRaw !== "object" ||
          !returnReceiptRaw || typeof returnReceiptRaw !== "object" ||
          !returnTxRaw || typeof returnTxRaw !== "object" ||
          !returnBlockRaw || typeof returnBlockRaw !== "object") {
        throw new Error("Payout, participant return or finalized block evidence is unavailable");
      }
      const receipt = receiptRaw as Receipt;
      const tx = txRaw as Transaction;
      const finalized = finalizedRaw as Block;
      const returnReceipt = returnReceiptRaw as Receipt;
      const returnTx = returnTxRaw as Transaction;
      const returnBlock = returnBlockRaw as Block;

      if (returnReceipt.transactionHash?.toLowerCase() !== input.participantReturn.transactionHash.toLowerCase() ||
          returnReceipt.status !== "0x1" || !returnReceipt.transactionIndex ||
          BigInt(returnReceipt.blockNumber) !== input.participantReturn.blockNumber) {
        throw new Error("Participant ABC return receipt does not match the queued cycle");
      }
      if (returnBlock.number !== "0x" + input.participantReturn.blockNumber.toString(16) ||
          returnBlock.hash?.toLowerCase() !== returnReceipt.blockHash.toLowerCase()) {
        throw new Error("Participant ABC return block is not canonical");
      }
      if (returnReceipt.from?.toLowerCase() !== input.participantReturn.participantWallet.toLowerCase()) {
        throw new Error("Participant ABC return receipt sender mismatch");
      }
      if (returnTx.hash?.toLowerCase() !== input.participantReturn.transactionHash.toLowerCase()) {
        throw new Error("Participant ABC return transaction hash mismatch: " + String(returnTx.hash) + " != " + input.participantReturn.transactionHash);
      }
      if (returnTx.from?.toLowerCase() !== input.participantReturn.participantWallet.toLowerCase()) {
        throw new Error("Participant ABC return transaction sender mismatch");
      }
      if (returnTx.to?.toLowerCase() !== market.tokenAddress.toLowerCase()) {
        throw new Error("Participant ABC return transaction token mismatch");
      }
      const returnData = "0xa9059cbb" +
        market.centralWallet.slice(2).toLowerCase().padStart(64, "0") +
        input.participantReturn.amountAbcAtomic.toString(16).padStart(64, "0");
      if (returnTx.input?.toLowerCase() !== returnData) {
        throw new Error("Participant ABC return calldata does not match exact cycle quantity");
      }
      const returnTransfers = returnReceipt.logs.filter((log) =>
        log.address?.toLowerCase() === market.tokenAddress.toLowerCase() &&
        log.topics?.[0]?.toLowerCase() === TRANSFER_EVENT &&
        log.topics.length === 3 &&
        addressTopic(log.topics[1]!) === input.participantReturn.participantWallet.toLowerCase() &&
        addressTopic(log.topics[2]!) === market.centralWallet.toLowerCase() &&
        /^0x[0-9a-f]{64}$/i.test(log.data) &&
        BigInt(log.data) === input.participantReturn.amountAbcAtomic
      );
      if (returnTransfers.length !== 1) {
        throw new Error("Participant ABC return receipt does not prove exact transfer to central wallet");
      }

      if (receipt.transactionHash?.toLowerCase() !== hash.toLowerCase() || receipt.status !== "0x1") {
        throw new Error("Vault payout transaction failed");
      }
      if (!tx.hash || !tx.from || !tx.to || !tx.input || tx.chainId === undefined ||
          tx.gas === undefined || tx.maxFeePerGas === undefined ||
          tx.maxPriorityFeePerGas === undefined || !receipt.transactionIndex) {
        throw new Error("Mined vault transaction lacks required evidence");
      }
      if (tx.hash.toLowerCase() !== hash.toLowerCase() ||
          tx.from.toLowerCase() !== expectedExecutor.toLowerCase() ||
          tx.to.toLowerCase() !== expectedVault.toLowerCase() ||
          tx.input.toLowerCase() !== input.request.data.toLowerCase() ||
          BigInt(tx.value) !== 0n || BigInt(tx.nonce) !== input.request.nonce ||
          BigInt(tx.gas) !== input.request.gasLimit ||
          BigInt(tx.maxFeePerGas) > input.request.maxFeePerGasWei ||
          BigInt(tx.maxPriorityFeePerGas) > input.request.maxPriorityFeePerGasWei ||
          BigInt(tx.chainId) !== 4663n ||
          receipt.from.toLowerCase() !== expectedExecutor.toLowerCase() ||
          receipt.to?.toLowerCase() !== expectedVault.toLowerCase()) {
        throw new Error("Mined vault transaction differs from authorized request");
      }

      const decoded = decodeFunctionData({
        abi: ABC_RECIPIENT_TREASURY_VAULT_ABI,
        data: input.request.data as Hex,
      });
      if (decoded.functionName !== "executePayout") throw new Error("Transaction is not executePayout");
      const [recipient, amount, payoutId, nonce, expiry, signature] = decoded.args;
      if (amount !== input.request.amountUsdGAtomic || amount <= 0n || !ADDRESS.test(recipient)) {
        throw new Error("Vault call amount or recipient mismatch");
      }
      if (expiry <= 0n || signature.length !== 132) {
        throw new Error("Vault policy signature is malformed");
      }
      const payoutLogs = receipt.logs.filter((log) =>
        log.address?.toLowerCase() === expectedVault.toLowerCase() &&
        log.topics?.[0]?.toLowerCase() === PAYOUT_EVENT &&
        log.topics.length === 4 &&
        log.topics[1]?.toLowerCase() === payoutId.toLowerCase() &&
        BigInt(log.topics[2]!) === nonce &&
        addressTopic(log.topics[3]!) === recipient.toLowerCase() &&
        /^0x[0-9a-f]{64}$/i.test(log.data) &&
        BigInt(log.data) === amount
      );
      const transferLogs = receipt.logs.filter((log) =>
        log.address?.toLowerCase() === market.quoteAssetAddress.toLowerCase() &&
        log.topics?.[0]?.toLowerCase() === TRANSFER_EVENT &&
        log.topics.length === 3 &&
        addressTopic(log.topics[1]!) === expectedVault.toLowerCase() &&
        addressTopic(log.topics[2]!) === recipient.toLowerCase() &&
        /^0x[0-9a-f]{64}$/i.test(log.data) &&
        BigInt(log.data) === amount
      );
      if (payoutLogs.length !== 1 || transferLogs.length !== 1) {
        throw new Error("Receipt does not prove one exact vault payout and USDG transfer");
      }

      const minedRaw = await rpc("eth_getBlockByNumber", [receipt.blockNumber, false]);
      if (!minedRaw || typeof minedRaw !== "object") throw new Error("Mined block unavailable");
      const mined = minedRaw as Block;
      const minedNumber = BigInt(receipt.blockNumber);
      const finalizedNumber = BigInt(finalized.number);
      if (mined.hash?.toLowerCase() !== receipt.blockHash.toLowerCase() ||
          mined.number !== receipt.blockNumber ||
          minedNumber > finalizedNumber ||
          input.participantReturn.blockNumber > finalizedNumber ||
          minedNumber < input.participantReturn.blockNumber) {
        throw new Error("Vault payout or participant ABC return is not canonically finalized");
      }
      if (minedNumber === input.participantReturn.blockNumber &&
          BigInt(receipt.transactionIndex) <= BigInt(returnReceipt.transactionIndex)) {
        throw new Error("Vault payout was mined before the participant ABC return");
      }
      if (!receipt.effectiveGasPrice || BigInt(receipt.gasUsed) <= 0n) {
        throw new Error("Receipt gas evidence unavailable");
      }
      const payoutGasWei = gasCostWei(receipt as never, tx);
      const payoutGasUsdG = await readGasCostUsdGAtomic(
        rpc, payoutGasWei, minedNumber, BigInt(mined.timestamp),
      );
      const payoutLogIndex = Number(BigInt(transferLogs[0]!.logIndex));
      if (!Number.isSafeInteger(payoutLogIndex) || payoutLogIndex < 0) {
        throw new Error("USDG transfer log index is invalid");
      }
      return {
        payoutTxHash: hash.toLowerCase(),
        payoutLogIndex,
        payoutAmountUsdGAtomic: amount,
        payoutGasCostWei: payoutGasWei,
        payoutExecutionCostUsdGAtomic: payoutGasUsdG,
        payoutBlockNumber: minedNumber,
        payoutBlockTimestamp: Number(BigInt(mined.timestamp)),
        transactionHash: hash.toLowerCase(),
        status: "FINALIZED_SUCCESS",
        chainId: 4663,
        executor: expectedExecutor.toLowerCase(),
        vault: expectedVault.toLowerCase(),
        recipient: recipient.toLowerCase(),
        amountUsdGAtomic: amount.toString(),
        payoutId,
        nonce: nonce.toString(),
        blockNumber: minedNumber.toString(),
        blockHash: receipt.blockHash.toLowerCase(),
        blockTimestamp: BigInt(mined.timestamp).toString(),
        confirmations: (finalizedNumber - minedNumber + 1n).toString(),
        gasUsed: BigInt(receipt.gasUsed).toString(),
        effectiveGasPriceWei: BigInt(receipt.effectiveGasPrice).toString(),
      };
    },
  };
}
