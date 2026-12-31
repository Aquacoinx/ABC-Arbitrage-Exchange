import { encodeFunctionData, type Address, type Hex } from "viem";

export const ABC_RECIPIENT_TREASURY_VAULT_ABI = [
  {
    type: "function",
    name: "executePayout",
    stateMutability: "nonpayable",
    inputs: [
      { name: "recipient", type: "address" },
      { name: "amount", type: "uint256" },
      { name: "payoutId", type: "bytes32" },
      { name: "nonce", type: "uint256" },
      { name: "expiry", type: "uint256" },
      { name: "signature", type: "bytes" },
    ],
    outputs: [],
  },
] as const;

export interface VaultPayoutCall {
  recipient: Address;
  amountUsdGAtomic: bigint;
  payoutId: Hex;
  nonce: bigint;
  expiry: bigint;
  policySignature: Hex;
}

/** Encodes only the vault's exact executePayout method; no token transfer fallback exists. */
export function encodeVaultPayoutCall(input: VaultPayoutCall): Hex {
  if (input.amountUsdGAtomic <= 0n || input.nonce < 0n || input.expiry <= 0n ||
      !/^0x[0-9a-f]{64}$/i.test(input.payoutId) ||
      !/^0x[0-9a-f]{130}$/i.test(input.policySignature)) {
    throw new Error("Vault payout call terms are invalid");
  }
  return encodeFunctionData({
    abi: ABC_RECIPIENT_TREASURY_VAULT_ABI,
    functionName: "executePayout",
    args: [
      input.recipient,
      input.amountUsdGAtomic,
      input.payoutId,
      input.nonce,
      input.expiry,
      input.policySignature,
    ],
  });
}
