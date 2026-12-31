import { hashTypedData, type Address, type Hex } from "viem";
import type { DigestSigner } from "./aws-kms-eip712-signer.js";

export interface VaultPayoutAuthorization {
  vaultAddress: Address;
  recipient: Address;
  amountUsdGAtomic: bigint;
  payoutId: Hex;
  nonce: bigint;
  expiry: bigint;
}

const payoutTypes = {
  Payout: [
    { name: "vault", type: "address" },
    { name: "token", type: "address" },
    { name: "recipient", type: "address" },
    { name: "amount", type: "uint256" },
    { name: "payoutId", type: "bytes32" },
    { name: "nonce", type: "uint256" },
    { name: "expiry", type: "uint256" },
  ],
} as const;

/** Produces the independent EIP-712 policy signature required by ABCRecipientTreasuryVault. */
export function createAwsKmsVaultPolicySigner(input: {
  digestSigner: DigestSigner;
  usdgTokenAddress: Address;
}) {
  return {
    async signPayout(payout: VaultPayoutAuthorization): Promise<Hex> {
      if (!/^0x[0-9a-f]{64}$/i.test(payout.payoutId)) throw new Error("Payout ID must be bytes32");
      if (payout.amountUsdGAtomic <= 0n || payout.nonce < 0n || payout.expiry <= 0n) {
        throw new Error("Vault payout authorization terms are invalid");
      }
      const digest = hashTypedData({
        domain: {
          name: "ABCRecipientTreasuryVault",
          version: "1",
          chainId: 4663,
          verifyingContract: payout.vaultAddress,
        },
        types: payoutTypes,
        primaryType: "Payout",
        message: {
          vault: payout.vaultAddress,
          token: input.usdgTokenAddress,
          recipient: payout.recipient,
          amount: payout.amountUsdGAtomic,
          payoutId: payout.payoutId,
          nonce: payout.nonce,
          expiry: payout.expiry,
        },
      });
      return input.digestSigner.signDigest(digest);
    },
  };
}
