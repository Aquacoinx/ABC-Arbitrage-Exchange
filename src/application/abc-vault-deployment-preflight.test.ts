import test from "node:test";
import assert from "node:assert/strict";
import { privateKeyToAccount } from "viem/accounts";
import type { Address } from "viem";
import { runAbcVaultDeploymentPreflight, ABC_VAULT_PREFLIGHT } from "./abc-vault-deployment-preflight.js";

const policyKey = "0x" + "0".repeat(63) + "1";
const executorKey = "0x" + "0".repeat(63) + "2";
const policyAddress = privateKeyToAccount(policyKey as `0x${string}`).address;
const executorAddress = privateKeyToAccount(executorKey as `0x${string}`).address;

function config(overrides: Record<string, unknown> = {}) {
  return {
    policyPrivateKey: policyKey, executorPrivateKey: executorKey,
    policyAddress, executorAddress, ownerAddress: ABC_VAULT_PREFLIGHT.treasuryOwner,
    chainId: 4663, usdgTokenAddress: ABC_VAULT_PREFLIGHT.usdgToken, vaultAddress: "PENDING",
    ...overrides,
  } as Parameters<typeof runAbcVaultDeploymentPreflight>[0];
}

test("read-only preflight derives and verifies two distinct signer addresses", () => {
  const result = runAbcVaultDeploymentPreflight(config());
  assert.equal(result.status, "PREFLIGHT_PASSED");
  assert.equal(result.policySignerAddress, policyAddress);
  assert.equal(result.executorAddress, executorAddress);
  assert.equal(result.ownerAddress, ABC_VAULT_PREFLIGHT.treasuryOwner);
  assert.equal(result.vaultAddress, "PENDING");
  assert.equal(result.signingPerformed, false);
  assert.equal(result.transactionBroadcast, false);
  assert.equal(result.liveExecutionEnabled, false);
});

test("rejects same key or address for both signing roles", () => {
  assert.throws(() => runAbcVaultDeploymentPreflight(config({
    executorPrivateKey: policyKey, executorAddress: policyAddress,
  })), /distinct addresses|separate private keys/);
});

test("rejects incorrect owner, chain, token and signer address", () => {
  assert.throws(() => runAbcVaultDeploymentPreflight(config({
    ownerAddress: "0x0000000000000000000000000000000000000001" as Address,
  })), /approved Treasury owner/);
  assert.throws(() => runAbcVaultDeploymentPreflight(config({ chainId: 1 })), /chain ID/);
  assert.throws(() => runAbcVaultDeploymentPreflight(config({
    usdgTokenAddress: "0x0000000000000000000000000000000000000001" as Address,
  })), /USDG token/);
  assert.throws(() => runAbcVaultDeploymentPreflight(config({
    policyAddress: executorAddress,
  })), /distinct addresses/);
  assert.throws(() => runAbcVaultDeploymentPreflight(config({
    policyAddress: "0x1111111111111111111111111111111111111111" as Address,
  })), /does not derive the configured policy signer address/);
});

test("rejects malformed private keys and an already-deployed vault", () => {
  assert.throws(() => runAbcVaultDeploymentPreflight(config({
    policyPrivateKey: "bad",
  })), /32-byte hex value/);
  assert.throws(() => runAbcVaultDeploymentPreflight(config({
    vaultAddress: "0x1111111111111111111111111111111111111111",
  })), /not accepted by the deployment-preparation preflight/);
});
