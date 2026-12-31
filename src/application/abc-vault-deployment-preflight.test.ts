import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { DescribeKeyCommand, GetPublicKeyCommand } from "@aws-sdk/client-kms";
import { publicKeyToAddress } from "viem/accounts";
import type { Address, Hex } from "viem";
import { runAbcVaultDeploymentPreflight, ABC_VAULT_PREFLIGHT } from "./abc-vault-deployment-preflight.js";

function makeKey() {
  const pair = generateKeyPairSync("ec", { namedCurve: "secp256k1" });
  const jwk = pair.publicKey.export({ format: "jwk" });
  const decode = (value: string) => Buffer.from(value.replace(/-/g, "+").replace(/_/g, "/"), "base64");
  const x = decode(jwk.x!), y = decode(jwk.y!);
  const address = publicKeyToAddress(("0x04" + Buffer.concat([x, y]).toString("hex")) as Hex);
  return { publicKey: new Uint8Array(pair.publicKey.export({ format: "der", type: "spki" })), address };
}

function config(policyAddress: Address, executorAddress: Address) {
  return {
    region: "eu-west-1", policyKeyId: "alias/abc-policy", executorKeyId: "alias/abc-executor",
    policyAddress, executorAddress, ownerAddress: ABC_VAULT_PREFLIGHT.treasuryOwner,
    chainId: 4663, usdgTokenAddress: ABC_VAULT_PREFLIGHT.usdgToken, vaultAddress: "PENDING",
  };
}

test("read-only preflight verifies two distinct enabled secp256k1 KMS keys and prepares vault args", async () => {
  const policy = makeKey(), executor = makeKey();
  const client = { async send(command: DescribeKeyCommand | GetPublicKeyCommand) {
    const keyId = command.input.KeyId;
    const isPolicy = keyId === "alias/abc-policy";
    const key = isPolicy ? policy : executor;
    if (command instanceof DescribeKeyCommand) return { KeyMetadata: {
      Enabled: true, KeyState: "Enabled", KeySpec: "ECC_SECG_P256K1",
      KeyUsage: "SIGN_VERIFY", SigningAlgorithms: ["ECDSA_SHA_256"],
    } };
    return { PublicKey: key.publicKey, KeySpec: "ECC_SECG_P256K1",
      KeyUsage: "SIGN_VERIFY", SigningAlgorithms: ["ECDSA_SHA_256"] };
  } };
  const result = await runAbcVaultDeploymentPreflight(client, config(policy.address, executor.address));
  assert.equal(result.status, "PREFLIGHT_PASSED");
  assert.equal(result.policySignerAddress, policy.address);
  assert.equal(result.executorAddress, executor.address);
  assert.equal(result.ownerAddress, ABC_VAULT_PREFLIGHT.treasuryOwner);
  assert.equal(result.vaultAddress, "PENDING");
  assert.equal(result.signingPerformed, false);
  assert.equal(result.transactionBroadcast, false);
  assert.equal(result.liveExecutionEnabled, false);
});

test("rejects duplicate KMS key IDs before contacting AWS", async () => {
  const key = makeKey();
  const cfg = config(key.address, makeKey().address);
  cfg.executorKeyId = cfg.policyKeyId;
  await assert.rejects(runAbcVaultDeploymentPreflight({ send: async () => { throw new Error("must not call AWS"); } }, cfg),
    /separate KMS keys/);
});

test("rejects incorrect owner, chain, token and signer address", async () => {
  const policy = makeKey(), executor = makeKey();
  const client = { send: async () => { throw new Error("must not call AWS"); } };
  await assert.rejects(runAbcVaultDeploymentPreflight(client, { ...config(policy.address, executor.address),
    ownerAddress: "0x0000000000000000000000000000000000000001" as Address }), /approved Treasury owner/);
  await assert.rejects(runAbcVaultDeploymentPreflight(client, { ...config(policy.address, executor.address), chainId: 1 }), /chain ID/);
  await assert.rejects(runAbcVaultDeploymentPreflight(client, { ...config(policy.address, executor.address),
    usdgTokenAddress: "0x0000000000000000000000000000000000000001" as Address }), /USDG token/);
  await assert.rejects(runAbcVaultDeploymentPreflight(client, { ...config(policy.address, executor.address),
    policyAddress: "0x0000000000000000000000000000000000000001" as Address }), /distinct addresses/);
});

test("rejects disabled or wrongly configured KMS keys", async () => {
  const policy = makeKey(), executor = makeKey();
  const client = { async send(command: DescribeKeyCommand | GetPublicKeyCommand) {
    if (command instanceof DescribeKeyCommand) return { KeyMetadata: {
      Enabled: false, KeyState: "Disabled", KeySpec: "ECC_SECG_P256K1",
      KeyUsage: "SIGN_VERIFY", SigningAlgorithms: ["ECDSA_SHA_256"],
    } };
    return {};
  } };
  await assert.rejects(runAbcVaultDeploymentPreflight(client, config(policy.address, executor.address)), /must be enabled/);
});
