import test from "node:test";
import assert from "node:assert/strict";
import { verifyAbcReturnWalletSigner } from "./abc-return-wallet-signer-preflight.js";

const keyOne = "0x" + "0".repeat(63) + "1";
const addressOne = "0x7e5f4552091a69125d5dfcb7b8c2659029395bdf" as `0x${string}`;

test("return-wallet preflight verifies the derived address without broadcasting", () => {
  assert.deepEqual(verifyAbcReturnWalletSigner(keyOne, addressOne), {
    status: "VERIFIED", address: addressOne,
  });
});

test("return-wallet preflight rejects a key for another wallet", () => {
  assert.deepEqual(verifyAbcReturnWalletSigner(keyOne, "0x0000000000000000000000000000000000000001"), {
    status: "MISMATCH",
  });
});

test("return-wallet preflight reports an absent secret without exposing it", () => {
  assert.deepEqual(verifyAbcReturnWalletSigner(undefined, addressOne), { status: "NOT_CONFIGURED" });
});

test("return-wallet preflight rejects malformed private-key configuration", () => {
  assert.deepEqual(verifyAbcReturnWalletSigner("not-a-private-key", addressOne), { status: "MISMATCH" });
});
