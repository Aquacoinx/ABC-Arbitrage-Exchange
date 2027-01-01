import { createPublicClient, http, getAddress, parseAbi } from "viem";
import { privateKeyToAccount } from "viem/accounts";

const CHAIN_ID = 4663;
const OWNER = getAddress("0xDD9bf2400F154f5fE67eA0C553652BeB53b478b1");
const USDG = getAddress("0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168");
const MAX_PAYOUT = 105_000_000n;
const abi = parseAbi([
  "function owner() view returns (address)",
  "function payoutExecutor() view returns (address)",
  "function payoutSigner() view returns (address)",
  "function usdg() view returns (address)",
  "function maxPayoutAmount() view returns (uint256)",
  "function paused() view returns (bool)",
]);
const erc20Abi = parseAbi(["function decimals() view returns (uint8)"]);

function required(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(name + " is required");
  return value;
}
function sameAddress(actual: string, expected: string, label: string): void {
  if (getAddress(actual) !== getAddress(expected)) throw new Error(label + " mismatch");
}

async function main() {
  const rpcUrl = required("ABC_ROBINHOOD_RPC_URL");
  const vault = getAddress(required("ABC_PAYOUT_VAULT_ADDRESS"));
  const expectedExecutor = getAddress(required("ABC_PAYOUT_EXECUTOR_ADDRESS"));
  const expectedSigner = getAddress(required("ABC_PAYOUT_POLICY_SIGNER_ADDRESS"));
  const client = createPublicClient({ transport: http(rpcUrl) });

  const [chainId, decimals, owner, executor, signer, token, maxPayout, paused] = await Promise.all([
    client.getChainId(),
    client.readContract({ address: USDG, abi: erc20Abi, functionName: "decimals" }),
    client.readContract({ address: vault, abi, functionName: "owner" }),
    client.readContract({ address: vault, abi, functionName: "payoutExecutor" }),
    client.readContract({ address: vault, abi, functionName: "payoutSigner" }),
    client.readContract({ address: vault, abi, functionName: "usdg" }),
    client.readContract({ address: vault, abi, functionName: "maxPayoutAmount" }),
    client.readContract({ address: vault, abi, functionName: "paused" }),
  ]);

  if (chainId !== CHAIN_ID) throw new Error("chain ID mismatch");
  if (decimals !== 6) throw new Error("live USDG decimals are not 6");
  sameAddress(owner, OWNER, "owner");
  sameAddress(executor, expectedExecutor, "executor");
  sameAddress(signer, expectedSigner, "policy signer");
  sameAddress(token, USDG, "USDG token");
  if (maxPayout !== MAX_PAYOUT || maxPayout !== 105n * 10n ** BigInt(decimals)) {
    throw new Error("105 USDG atomic-unit limit mismatch");
  }
  if (!paused) throw new Error("vault is not paused");
  if (owner.toLowerCase() === executor.toLowerCase() ||
      owner.toLowerCase() === signer.toLowerCase() ||
      executor.toLowerCase() === signer.toLowerCase()) {
    throw new Error("vault roles are not distinct");
  }
  process.stdout.write("ABC_VAULT_READONLY_VERIFICATION_PASSED\n");
  process.stdout.write("chainId=4663 decimals=6 maxPayoutAtomic=105000000 paused=true\n");
  process.stdout.write("owner, executor, policy signer and token identities match configured values\n");
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : "read-only verification failed";
  process.stderr.write("ABC vault read-only verification failed: " + message + "\n");
  process.exitCode = 1;
});
