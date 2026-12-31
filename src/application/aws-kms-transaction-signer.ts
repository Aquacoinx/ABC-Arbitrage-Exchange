import {
  keccak256,
  serializeTransaction,
  type Address,
  type Hex,
  type TransactionSerializableEIP1559,
} from "viem";
import type { DigestSigner } from "./aws-kms-eip712-signer.js";

function signatureParts(signature: Hex): { r: Hex; s: Hex; yParity: 0 | 1 } {
  if (!/^0x[0-9a-f]{130}$/i.test(signature)) {
    throw new Error("KMS signer returned a malformed Ethereum signature");
  }
  const v = Number.parseInt(signature.slice(130, 132), 16);
  if (v !== 27 && v !== 28) throw new Error("KMS signer returned an invalid recovery value");
  return {
    r: `0x${signature.slice(2, 66)}` as Hex,
    s: `0x${signature.slice(66, 130)}` as Hex,
    yParity: (v - 27) as 0 | 1,
  };
}

/**
 * Adapts the KMS EIP-712 digest signer to EIP-1559 transaction signing.
 * The transaction hash is computed locally; the private key never leaves KMS.
 * Fee values are supplied by the caller from live fee estimation and policy.
 */
export function createAwsKmsTransactionSigner(input: {
  digestSigner: DigestSigner;
}) {
  return {
    async signTransaction(transaction: {
      chainId: number;
      to: string;
      data: string;
      valueWei: bigint;
      gasLimit: bigint;
      maxFeePerGasWei: bigint;
      maxPriorityFeePerGasWei: bigint;
      nonce: bigint;
    }): Promise<string> {
      if (transaction.chainId !== 4663) {
        throw new Error("AWS KMS transaction signer is restricted to Robinhood Chain 4663");
      }
      if (!/^0x[0-9a-f]{40}$/i.test(transaction.to)) {
        throw new Error("Transaction recipient is invalid");
      }
      if (!/^0x(?:[0-9a-f]{2})*$/i.test(transaction.data)) {
        throw new Error("Transaction calldata is invalid");
      }
      if (transaction.valueWei !== 0n || transaction.gasLimit <= 0n ||
          transaction.nonce < 0n || transaction.nonce > BigInt(Number.MAX_SAFE_INTEGER) || transaction.maxFeePerGasWei <= 0n ||
          transaction.maxPriorityFeePerGasWei < 0n ||
          transaction.maxPriorityFeePerGasWei > transaction.maxFeePerGasWei) {
        throw new Error("EIP-1559 transaction terms are invalid");
      }

      const unsigned = {
        type: "eip1559",
        chainId: transaction.chainId,
        nonce: Number(transaction.nonce),
        maxFeePerGas: transaction.maxFeePerGasWei,
        maxPriorityFeePerGas: transaction.maxPriorityFeePerGasWei,
        gas: transaction.gasLimit,
        to: transaction.to as Address,
        value: transaction.valueWei,
        data: transaction.data as Hex,
      } satisfies TransactionSerializableEIP1559;

      const digest = keccak256(serializeTransaction(unsigned));
      const signature = await input.digestSigner.signDigest(digest);
      return serializeTransaction(unsigned, signatureParts(signature));
    },
  };
}
