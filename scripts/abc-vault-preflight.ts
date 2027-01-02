import type { Address } from "viem";
import { runAbcVaultDeploymentPreflight } from "../src/application/abc-vault-deployment-preflight.js";
import { ABC_PONS_V4_MARKET } from "../src/application/abc-pons-v4-market.js";

const required = (name: string): string => {
  const value = process.env[name]?.trim();
  if (!value || value === "[SENSITIVE]") throw new Error(name + " is unavailable in this runtime");
  return value;
};

async function main() {
  const policyPrivateKey = required("ABC_PAYOUT_POLICY_PRIVATE_KEY");
  const executorPrivateKey = required("ABC_PAYOUT_EXECUTOR_PRIVATE_KEY");

  const result = runAbcVaultDeploymentPreflight({
    policyPrivateKey,
    executorPrivateKey,
    policyAddress: required("ABC_PAYOUT_POLICY_SIGNER_ADDRESS") as Address,
    executorAddress: required("ABC_PAYOUT_EXECUTOR_ADDRESS") as Address,
    ownerAddress: ABC_PONS_V4_MARKET.centralWallet as Address,
    chainId: (() => { const value = required("ABC_PAYOUT_CHAIN_ID"); if (!/^[0-9]+$/.test(value)) throw new Error("ABC_PAYOUT_CHAIN_ID must be an integer"); return Number(value); })(),
    usdgTokenAddress: required("ABC_PAYOUT_USDG_TOKEN_ADDRESS") as Address,
    vaultAddress: "PENDING",
  });
  process.stdout.write(JSON.stringify(result, (_, value) => typeof value === "bigint" ? value.toString() : value, 2) + "\n");
}

main().catch((error: unknown) => {
  const failure = error as { message?: unknown };
  process.stderr.write("ABC vault preflight failed: " +
    (typeof failure?.message === "string" ? failure.message : "configuration error") + "\n");
  process.exitCode = 1;
});
