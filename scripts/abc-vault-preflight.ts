import { KMSClient } from "@aws-sdk/client-kms";
import { ABC_VAULT_PREFLIGHT, runAbcVaultDeploymentPreflight } from "../src/application/abc-vault-deployment-preflight.js";
import type { Address } from "viem";

const required = (name: string): string => {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(name + " is required");
  return value;
};

async function main() {
  const region = process.env.AWS_REGION || process.env.AWS_DEFAULT_REGION || "";
  if (!region) throw new Error("AWS_REGION or AWS_DEFAULT_REGION is required");\n  const client = new KMSClient({ region });
  try {
    const result = await runAbcVaultDeploymentPreflight(client, {
      region,
      policyKeyId: required("ABC_PAYOUT_POLICY_KMS_KEY_ID"),
      executorKeyId: required("ABC_PAYOUT_EXECUTOR_KMS_KEY_ID"),
      policyAddress: required("ABC_PAYOUT_POLICY_SIGNER_ADDRESS") as Address,
      executorAddress: required("ABC_PAYOUT_EXECUTOR_ADDRESS") as Address,
      ownerAddress: required("ABC_EXECUTION_TREASURY_WALLET") as Address,
      chainId: Number(required("ABC_PAYOUT_CHAIN_ID")),
      usdgTokenAddress: required("ABC_PAYOUT_USDG_TOKEN_ADDRESS") as Address,
      vaultAddress: process.env.ABC_PAYOUT_VAULT_ADDRESS || "PENDING",
    });
    process.stdout.write(JSON.stringify(result, (_, value) => typeof value === "bigint" ? value.toString() : value, 2) + "\\n");
  } finally {
    client.destroy();
  }
}

main().catch((error: unknown) => {
  const failure = error as { message?: unknown };
  process.stderr.write("ABC vault preflight failed: " +
    (typeof failure?.message === "string" ? failure.message : "configuration error") + "\\n");
  process.exitCode = 1;
});
