import test from "node:test";
import assert from "node:assert/strict";
import { createAwsKmsTransactionSigner } from "./aws-kms-transaction-signer.js";

const signature = ("0x" + "0".repeat(63) + "1" + "0".repeat(63) + "1" + "1b") as `0x${string}`;

test("signs an EIP-1559 transaction digest with the injected KMS signer", async () => {
  let seenDigest = "";
  const signer = createAwsKmsTransactionSigner({
    digestSigner: {
      signDigest: async (digest) => { seenDigest = digest; return signature; },
    },
  });
  const raw = await signer.signTransaction({
    chainId: 4663,
    to: "0x1111111111111111111111111111111111111111",
    data: "0x12345678",
    valueWei: 0n,
    gasLimit: 180_000n,
    maxFeePerGasWei: 2_000_000_000n,
    maxPriorityFeePerGasWei: 100_000_000n,
    nonce: 7n,
  });
  assert.match(seenDigest, /^0x[0-9a-f]{64}$/i);
  assert.match(raw, /^0x02[0-9a-f]+$/i);
});

test("rejects non-Robinhood chain and invalid EIP-1559 fee terms before signing", async () => {
  let calls = 0;
  const signer = createAwsKmsTransactionSigner({
    digestSigner: { signDigest: async () => { calls++; return signature; } },
  });
  const request = {
    chainId: 4663,
    to: "0x1111111111111111111111111111111111111111",
    data: "0x12345678",
    valueWei: 0n,
    gasLimit: 180_000n,
    maxFeePerGasWei: 2_000_000_000n,
    maxPriorityFeePerGasWei: 100_000_000n,
    nonce: 7n,
  };
  await assert.rejects(signer.signTransaction({ ...request, chainId: 1 }), /Robinhood Chain 4663/);
  await assert.rejects(signer.signTransaction({ ...request, maxPriorityFeePerGasWei: 3_000_000_000n }), /terms are invalid/);
  assert.equal(calls, 0);
});
