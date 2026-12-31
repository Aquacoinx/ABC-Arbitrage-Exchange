import test from "node:test";
import assert from "node:assert/strict";
import { keccak256, recoverAddress } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { createPrivateKeyDigestSigner } from "./private-key-digest-signer.js";

const executorKey = "0x" + "0".repeat(63) + "1";
const policyKey = "0x" + "0".repeat(63) + "2";
const digest = keccak256("0x1234567890abcdef");

test("executor and policy keys derive distinct configured addresses", () => {
  const executor = privateKeyToAccount(executorKey as `0x${string}`);
  const policy = privateKeyToAccount(policyKey as `0x${string}`);
  assert.notEqual(executor.address.toLowerCase(), policy.address.toLowerCase());
  assert.equal(createPrivateKeyDigestSigner({
    privateKey: executorKey, expectedAddress: executor.address,
  }).address, executor.address);
  assert.equal(createPrivateKeyDigestSigner({
    privateKey: policyKey, expectedAddress: policy.address,
  }).address, policy.address);
});

test("digest signature recovers the expected signer address", async () => {
  const account = privateKeyToAccount(executorKey as `0x${string}`);
  const signer = createPrivateKeyDigestSigner({ privateKey: executorKey, expectedAddress: account.address });
  const signature = await signer.signDigest(digest);
  assert.equal((await recoverAddress({ hash: digest, signature })).toLowerCase(), account.address.toLowerCase());
});

test("wrong configured signer address is rejected before signing", () => {
  assert.throws(() => createPrivateKeyDigestSigner({
    privateKey: executorKey, expectedAddress: "0x1111111111111111111111111111111111111111",
  }), /does not derive the configured signer address/);
});

test("malformed private key is rejected", () => {
  assert.throws(() => createPrivateKeyDigestSigner({
    privateKey: "not-a-private-key", expectedAddress: "0x1111111111111111111111111111111111111111",
  }), /32-byte hex value/);
});
