import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";

/**
 * Run locally in a trusted terminal only. This script makes no network calls
 * and never writes generated secrets to disk. Its output contains live private
 * keys: do not paste it into chat, commit it, screenshot it, or share it.
 */
const policyPrivateKey = generatePrivateKey();
const executorPrivateKey = generatePrivateKey();
const policyAddress = privateKeyToAccount(policyPrivateKey).address;
const executorAddress = privateKeyToAccount(executorPrivateKey).address;

if (policyAddress.toLowerCase() === executorAddress.toLowerCase()) {
  throw new Error("CSPRNG unexpectedly produced duplicate signer identities");
}

process.stdout.write([
  "ABC PAYOUT SIGNERS — KEEP THIS OUTPUT PRIVATE",
  "",
  "ABC_PAYOUT_POLICY_PRIVATE_KEY=" + policyPrivateKey,
  "ABC_PAYOUT_POLICY_SIGNER_ADDRESS=" + policyAddress,
  "",
  "ABC_PAYOUT_EXECUTOR_PRIVATE_KEY=" + executorPrivateKey,
  "ABC_PAYOUT_EXECUTOR_ADDRESS=" + executorAddress,
  "",
  "The keys are independent. Do not use either as the Treasury owner.",
  "Copy the values directly into Vercel Production environment secrets.",
  "Never send this output to ChatGPT or commit it to Git.",
  "",
].join("\n"));
