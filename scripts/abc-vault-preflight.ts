import { privateKeyToAccount } from "viem/accounts";
import type { Address, Hex } from "viem";
import { runAbcVaultDeploymentPreflight } from "../src/application/abc-vault-deployment-preflight.js";

const required = (name: string): string => {
  const value = process.env[name]?.trim();
  if (!value || value === "[SENSITIVE]") throw new Error(name + " is unavailable in this runtime");
  return value;
};

async function main() {
  const policyPrivateKey = required("ABC_PAYOUT_POLICY_PRIVATE_KEY") as Hex;
  const executorPrivateKey = required("ABC_PAYOUT_EXECUTOR_PRIVATE_KEY") as Hex;
  const policyAddress = privateKeyToAccount(policyPrivateKey).address;
  const executorAddress = privateKeyToAccount(executorPrivateKey).address;

  const result = runAbcVaultDeploymentPreflight({
    policyPrivateKey,
    executorPrivateKey,
    policyAddress,
    executorAddress,
    ownerAddress: required("ABC_EXECUTION_TREASURY_WALLET") as Address,
    chainId: Number(required("ABC_PAYOUT_CHAIN_ID")),
    usdgTokenAddress: required("ABC_PAYOUT_USDG_TOKEN_ADDRESS") as Address,
    vaultAddress: process.env.ABC_PAYOUT_VAULT_ADDRESS || "PENDING",
  });
  process.stdout.write(JSON.stringify(result, (_, value) => typeof value === "bigint" ? value.toString() : value, 2) + "\n");
}

main().catch((error: unknown) => {
  const failure = error as { message?: unknown };
  process.stderr.write("ABC vault preflight failed: " +
    (typeof failure?.message === "string" ? failure.message : "configuration error") + "\n");
  process.exitCode = 1;
});
