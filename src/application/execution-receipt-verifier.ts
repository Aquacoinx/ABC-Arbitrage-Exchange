import { ABC_PONS_V4_MARKET as market } from "./abc-pons-v4-market.js";
import type { RpcTransport } from "./pons-v4-readonly-provider.js";
import type { ExecutionRequest } from "./execution-controller.js";

const HASH = /^0x[0-9a-f]{64}$/i;
const ADDRESS = /^0x[0-9a-f]{40}$/i;
const CHAIN_ID = 4663n;
interface Receipt {
  transactionHash: string; transactionIndex: string; blockNumber: string;
  blockHash: string; status: string; from: string; to: string | null;
  gasUsed: string; effectiveGasPrice?: string;
}
interface Block { number: string; hash: string; timestamp: string; }
interface Transaction {
  hash: string; from: string; to: string | null; input: string; value: string;
  nonce: string; chainId?: string; gas?: string; maxFeePerGas?: string;
}
export interface VerifiedExecutionReceipt {
  transactionHash: string; status: "FINALIZED_SUCCESS";
  chainId: 4663; sender: string; recipient: string; blockNumber: string;
  blockHash: string; blockTimestamp: string; confirmations: string;
  gasUsed: string; effectiveGasPriceWei: string; transactionIndex: string;
}

/** Read-only verifier for a transaction submitted through OKX Wallet. */
export function createExecutionReceiptVerifier(rpc: RpcTransport, expectedTreasury = market.centralWallet) {
  if (!ADDRESS.test(expectedTreasury)) throw new Error("Invalid expected treasury address");
  return {
    async verify(input: { transactionHash: string; request: ExecutionRequest }): Promise<VerifiedExecutionReceipt> {
      const txHash = input.transactionHash;
      if (!HASH.test(txHash)) throw new Error("A valid transaction hash is required");
      if (input.request.chainId !== Number(CHAIN_ID)) throw new Error("Execution request is not for Robinhood Chain 4663");
      const chainId = BigInt(String(await rpc("eth_chainId", [])));
      if (chainId !== CHAIN_ID) throw new Error("Receipt RPC is connected to the wrong chain");
      const [receiptRaw, txRaw, finalizedRaw] = await Promise.all([
        rpc("eth_getTransactionReceipt", [txHash]),
        rpc("eth_getTransactionByHash", [txHash]),
        rpc("eth_getBlockByNumber", ["finalized", false]),
      ]);
      if (!receiptRaw || typeof receiptRaw !== "object") throw new Error("Transaction receipt is not yet available");
      if (!txRaw || typeof txRaw !== "object") throw new Error("Transaction details are not yet available");
      if (!finalizedRaw || typeof finalizedRaw !== "object") throw new Error("Finalized chain head is unavailable");
      const receipt = receiptRaw as Receipt, tx = txRaw as Transaction, finalized = finalizedRaw as Block;
      if (receipt.transactionHash?.toLowerCase() !== txHash.toLowerCase() || receipt.status !== "0x1") {
        throw new Error("Transaction failed or receipt hash does not match");
      }
      if (!receipt.blockNumber || !receipt.blockHash || !receipt.gasUsed ||
          !receipt.transactionIndex || !receipt.from || !receipt.to) throw new Error("Transaction receipt is incomplete");
      // Receipt verification is fail-closed: RPCs must return the fields needed
      // to prove the exact authorized transaction, not merely a successful hash.
      if (!tx.hash || !tx.from || !tx.to || !tx.input || tx.value === undefined ||
          tx.nonce === undefined || tx.chainId === undefined || tx.gas === undefined ||
          tx.maxFeePerGas === undefined) {
        throw new Error("Transaction is missing required authorization evidence");
      }
      if (tx.hash.toLowerCase() !== txHash.toLowerCase() ||
          tx.from.toLowerCase() !== expectedTreasury.toLowerCase() ||
          tx.to.toLowerCase() !== input.request.to.toLowerCase() ||
          tx.input.toLowerCase() !== input.request.data.toLowerCase() ||
          BigInt(tx.value) !== 0n || BigInt(tx.nonce) !== input.request.nonce ||
          BigInt(tx.gas) !== input.request.gasLimit ||
          BigInt(tx.maxFeePerGas) > input.request.maxFeePerGasWei ||
          BigInt(tx.chainId) !== CHAIN_ID) {
        throw new Error("Mined transaction does not match the authorized ABC treasury request");
      }
      if (receipt.from.toLowerCase() !== expectedTreasury.toLowerCase() ||
          receipt.to.toLowerCase() !== input.request.to.toLowerCase()) {
        throw new Error("Receipt sender or recipient does not match the authorized request");
      }
      const minedBlockRaw = await rpc("eth_getBlockByNumber", [receipt.blockNumber, false]);
      if (!minedBlockRaw || typeof minedBlockRaw !== "object") throw new Error("Mined block is unavailable");
      const minedBlock = minedBlockRaw as Block;
      const minedNumber = BigInt(receipt.blockNumber), finalizedNumber = BigInt(finalized.number);
      if (minedBlock.number !== receipt.blockNumber ||
          minedBlock.hash?.toLowerCase() !== receipt.blockHash.toLowerCase()) {
        throw new Error("Receipt block hash does not match the canonical block");
      }
      if (minedNumber > finalizedNumber) throw new Error("Transaction has not reached finalized chain state");
      const gasPrice = receipt.effectiveGasPrice;
      if (!gasPrice || BigInt(receipt.gasUsed) <= 0n) throw new Error("Finalized receipt is missing gas-cost evidence");
      return {
        transactionHash: txHash.toLowerCase(), status: "FINALIZED_SUCCESS",
        chainId: 4663, sender: receipt.from.toLowerCase(),
        recipient: receipt.to.toLowerCase(), blockNumber: minedNumber.toString(),
        blockHash: receipt.blockHash.toLowerCase(),
        blockTimestamp: BigInt(minedBlock.timestamp).toString(),
        confirmations: (finalizedNumber - minedNumber + 1n).toString(),
        gasUsed: BigInt(receipt.gasUsed).toString(),
        effectiveGasPriceWei: BigInt(gasPrice).toString(),
        transactionIndex: BigInt(receipt.transactionIndex).toString(),
      };
    },
  };
}
