import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { keccak256, type Hex } from "viem";

const artifactPath = "out/ABCRecipientTreasuryVault.sol/ABCRecipientTreasuryVault.json";
const expectedCompiler = "0.8.23";
const expectedChainId = 4663;

function run(command: string, args: string[]): string {
  return execFileSync(command, args, { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] }).trim();
}

function main(): void {
  const compiler = run("forge", ["--version"]);
  if (!compiler.includes("1.11.0")) throw new Error("Foundry v1.11.0 is required for reproducible ABC vault builds");
  run("forge", ["build", "--root", ".", "--force"]);
  const artifact = JSON.parse(readFileSync(artifactPath, "utf8")) as {
    abi?: unknown[];
    metadata?: string | { compiler?: { version?: string } };
    bytecode?: { object?: string };
    deployedBytecode?: { object?: string };
  };
  const initcode = artifact.bytecode?.object;
  const runtime = artifact.deployedBytecode?.object;
  if (!Array.isArray(artifact.abi) || !initcode || !runtime ||
      !/^0x[0-9a-f]+$/i.test(initcode) || !/^0x[0-9a-f]+$/i.test(runtime)) {
    throw new Error("Foundry artifact is missing ABI, initcode, or deployed runtime bytecode");
  }
  if (initcode === "0x" || runtime === "0x") throw new Error("Vault bytecode is empty");
  const initcodeHash = keccak256(initcode as Hex);
  const runtimeCodeHash = keccak256(runtime as Hex);
  const metadata = typeof artifact.metadata === "string"\n    ? JSON.parse(artifact.metadata) as { compiler?: { version?: string } }\n    : artifact.metadata ?? null;
  const compilerVersion = metadata?.compiler?.version ?? "unknown";
  if (!compilerVersion.startsWith(expectedCompiler + "+")) {
    throw new Error("Vault artifact compiler mismatch: expected Solidity " + expectedCompiler + ", got " + compilerVersion);
  }
  process.stdout.write([
    "ABC_VAULT_BUILD_PASSED",
    "chainId=" + expectedChainId,
    "solc=" + compilerVersion,
    "initcodeBytes=" + ((initcode.length - 2) / 2),
    "initcodeKeccak256=" + initcodeHash,
    "runtimeBytes=" + ((runtime.length - 2) / 2),
    "runtimeCodeHash=" + runtimeCodeHash,
    "artifact=" + artifactPath,
    "broadcast=false",
  ].join("\n") + "\n");
}

try {
  main();
} catch (error) {
  process.stderr.write("ABC vault build failed: " + (error instanceof Error ? error.message : "unknown error") + "\n");
  process.exitCode = 1;
}
