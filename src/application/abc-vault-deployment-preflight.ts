import { privateKeyToAccount } from "viem/accounts";
import type { Address, Hex } from "viem";

export const ABC_VAULT_PREFLIGHT = Object.freeze({
  chainId: 4663,
  treasuryOwner: "0xDD9bf2400F154f5fE67eA0C553652BeB53b478b1" as Address,
  usdgToken: "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168" as Address,
  maxPayoutAmount: 105_000_000n,
});

export interface VaultSignerConfiguration {
  policyPrivateKey: string;
  executorPrivateKey: string;
  policyAddress: Address;
  executorAddress: Address;
  ownerAddress: Address;
  chainId: number;
  usdgTokenAddress: Address;
  vaultAddress: string;
}

function requiredAddress(value: string, label: string): Address {
  if (!/^0x[0-9a-f]{40}$/i.test(value)) throw new Error(label + " must be a 20-byte EVM address");
  return value as Address;
}

function deriveAddress(privateKey: string, label: string): Address {
  if (!/^0x[0-9a-f]{64}$/i.test(privateKey)) throw new Error(label + " private key must be a 32-byte hex value");
  return privateKeyToAccount(privateKey as Hex).address;
}

/** Read-only preflight. It derives addresses locally and never signs or broadcasts. */
export function runAbcVaultDeploymentPreflight(config: VaultSignerConfiguration) {
  if (!config.policyPrivateKey.trim() || !config.executorPrivateKey.trim()) {
    throw new Error("Both dedicated payout signer private keys are required");
  }
  const owner = requiredAddress(config.ownerAddress, "Treasury owner");
  const policyAddress = requiredAddress(config.policyAddress, "Policy signer");
  const executorAddress = requiredAddress(config.executorAddress, "Executor signer");
  const token = requiredAddress(config.usdgTokenAddress, "USDG token");
  if (owner.toLowerCase() !== ABC_VAULT_PREFLIGHT.treasuryOwner.toLowerCase()) {
    throw new Error("Vault owner does not match the approved Treasury owner");
  }
  if (config.chainId !== ABC_VAULT_PREFLIGHT.chainId) throw new Error("Vault chain ID must be Robinhood Chain 4663");
  if (token.toLowerCase() !== ABC_VAULT_PREFLIGHT.usdgToken.toLowerCase()) {
    throw new Error("Vault USDG token does not match the approved token");
  }
  if (policyAddress.toLowerCase() === executorAddress.toLowerCase() ||
      policyAddress.toLowerCase() === owner.toLowerCase() ||
      executorAddress.toLowerCase() === owner.toLowerCase()) {
    throw new Error("Treasury owner, policy signer and executor must be distinct addresses");
  }
  if (config.vaultAddress && config.vaultAddress !== "PENDING") {
    requiredAddress(config.vaultAddress, "Vault address");
    throw new Error("A deployed vault address is not accepted by the deployment-preparation preflight");
  }
  const derivedPolicy = deriveAddress(config.policyPrivateKey, "Policy signer");
  const derivedExecutor = deriveAddress(config.executorPrivateKey, "Executor signer");
  if (derivedPolicy.toLowerCase() !== policyAddress.toLowerCase()) {
    throw new Error("Policy private key does not derive the configured policy signer address");
  }
  if (derivedExecutor.toLowerCase() !== executorAddress.toLowerCase()) {
    throw new Error("Executor private key does not derive the configured executor address");
  }
  if (derivedPolicy.toLowerCase() === derivedExecutor.toLowerCase()) {
    throw new Error("Policy signer and executor must use separate private keys");
  }
  return Object.freeze({
    status: "PREFLIGHT_PASSED" as const,
    chainId: ABC_VAULT_PREFLIGHT.chainId,
    ownerAddress: owner,
    usdgTokenAddress: token,
    policySignerAddress: derivedPolicy,
    executorAddress: derivedExecutor,
    maxPayoutAmount: ABC_VAULT_PREFLIGHT.maxPayoutAmount,
    vaultAddress: "PENDING" as const,
    deploymentPrepared: true,
    signingPerformed: false,
    transactionBroadcast: false,
    liveExecutionEnabled: false,
  });
}
