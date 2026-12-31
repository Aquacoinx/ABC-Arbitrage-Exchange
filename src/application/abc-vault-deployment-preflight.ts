import { DescribeKeyCommand, GetPublicKeyCommand, type KMSClient } from "@aws-sdk/client-kms";
import { createPublicKey } from "node:crypto";
import { publicKeyToAddress } from "viem/accounts";
import type { Address, Hex } from "viem";

export const ABC_VAULT_PREFLIGHT = Object.freeze({
  chainId: 4663,
  treasuryOwner: "0xDD9bf2400F154f5fE67eA0C553652BeB53b478b1" as Address,
  usdgToken: "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168" as Address,
  maxPayoutAmount: 105_000_000n,
});

export interface KmsPublicKeyReader {
  send(command: DescribeKeyCommand | GetPublicKeyCommand): Promise<any>;
}

export interface VaultSignerConfiguration {
  region: string;
  policyKeyId: string;
  executorKeyId: string;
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

function deriveAddress(spki: Uint8Array): Address {
  const key = createPublicKey({ key: Buffer.from(spki), format: "der", type: "spki" });
  const jwk = key.export({ format: "jwk" });
  if (jwk.kty !== "EC" || jwk.crv !== "secp256k1" || !jwk.x || !jwk.y) {
    throw new Error("KMS public key is not secp256k1");
  }
  const decode = (value: string) => Buffer.from(value.replace(/-/g, "+").replace(/_/g, "/"), "base64");
  const x = decode(jwk.x), y = decode(jwk.y);
  if (x.length !== 32 || y.length !== 32) throw new Error("KMS public key coordinates are invalid");
  return publicKeyToAddress(("0x04" + Buffer.concat([x, y]).toString("hex")) as Hex);
}

/** Read-only preflight. It never invokes Sign, deploys a contract, or broadcasts a transaction. */
export async function runAbcVaultDeploymentPreflight(
  client: KmsPublicKeyReader,
  config: VaultSignerConfiguration,
) {
  if (!config.region.trim() || !config.policyKeyId.trim() || !config.executorKeyId.trim()) {
    throw new Error("AWS region and both dedicated KMS key IDs are required");
  }
  if (config.policyKeyId === config.executorKeyId) throw new Error("Policy signer and executor must use separate KMS keys");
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

  const verify = async (keyId: string, expected: Address, role: string) => {
    const described = await client.send(new DescribeKeyCommand({ KeyId: keyId }));
    const metadata = described.KeyMetadata;
    if (!metadata || metadata.Enabled !== true || metadata.KeyState !== "Enabled" ||
        metadata.KeySpec !== "ECC_SECG_P256K1" || metadata.KeyUsage !== "SIGN_VERIFY" ||
        !metadata.SigningAlgorithms?.includes("ECDSA_SHA_256")) {
      throw new Error(role + " KMS key must be enabled secp256k1 SIGN_VERIFY with ECDSA_SHA_256");
    }
    const publicResult = await client.send(new GetPublicKeyCommand({ KeyId: keyId }));
    if (publicResult.KeySpec !== "ECC_SECG_P256K1" || publicResult.KeyUsage !== "SIGN_VERIFY" ||
        !publicResult.SigningAlgorithms?.includes("ECDSA_SHA_256") ||
        !(publicResult.PublicKey instanceof Uint8Array)) {
      throw new Error(role + " KMS public-key metadata is invalid");
    }
    const derived = deriveAddress(publicResult.PublicKey);
    if (derived.toLowerCase() !== expected.toLowerCase()) {
      throw new Error(role + " KMS-derived Ethereum address does not match configured signer address");
    }
    return derived;
  };

  const [verifiedPolicySigner, verifiedExecutorSigner] = await Promise.all([
    verify(config.policyKeyId, policyAddress, "Policy signer"),
    verify(config.executorKeyId, executorAddress, "Executor signer"),
  ]);
  return Object.freeze({
    status: "PREFLIGHT_PASSED" as const,
    chainId: ABC_VAULT_PREFLIGHT.chainId,
    ownerAddress: owner,
    usdgTokenAddress: token,
    policySignerAddress: verifiedPolicySigner,
    executorAddress: verifiedExecutorSigner,
    maxPayoutAmount: ABC_VAULT_PREFLIGHT.maxPayoutAmount,
    vaultAddress: "PENDING" as const,
    deploymentPrepared: true,
    signingPerformed: false,
    transactionBroadcast: false,
    liveExecutionEnabled: false,
  });
}
