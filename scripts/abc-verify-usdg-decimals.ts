import { createPublicClient, http, getAddress, parseAbi } from "viem";

const TOKEN = getAddress("0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168");
const CHAIN_ID = 4663;
const abi = parseAbi(["function decimals() view returns (uint8)"]);

async function main() {
  const rpcUrl = process.env.ABC_ROBINHOOD_RPC_URL || "https://rpc.mainnet.chain.robinhood.com";
  const client = createPublicClient({ transport: http(rpcUrl) });
  const [chainId, decimals] = await Promise.all([
    client.getChainId(),
    client.readContract({ address: TOKEN, abi, functionName: "decimals" }),
  ]);
  if (chainId !== CHAIN_ID) throw new Error("RPC is not Robinhood Chain 4663");
  if (decimals !== 6) throw new Error("Canonical USDG decimals are not 6");
  const maxPayout = 105_000_000n;
  if (maxPayout !== 105n * 10n ** BigInt(decimals)) {
    throw new Error("105 USDG atomic-unit conversion mismatch");
  }
  process.stdout.write("ABC_USDG_LIVE_DECIMALS_VERIFIED\n");
  process.stdout.write("chainId=4663 token=" + TOKEN + " decimals=6 maxPayoutAtomic=105000000 (105 USDG)\n");
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : "USDG verification failed";
  process.stderr.write("ABC USDG decimal verification failed: " + message + "\n");
  process.exitCode = 1;
});
