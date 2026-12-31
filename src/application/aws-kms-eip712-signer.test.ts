import test from "node:test";
import assert from "node:assert/strict";
import { decodeAwsKmsEcdsaSignature } from "./aws-kms-eip712-signer.js";

function derInteger(value: number[]): number[] {
  const bytes = value[0]! & 0x80 ? [0, ...value] : value;
  return [0x02, bytes.length, ...bytes];
}
function derSignature(r: number[], s: number[]): Uint8Array {
  const body = [...derInteger(r), ...derInteger(s)];
  return new Uint8Array([0x30, body.length, ...body]);
}

test("decodes canonical DER ECDSA signature scalars", () => {
  const decoded = decodeAwsKmsEcdsaSignature(derSignature([1], [2]));
  assert.equal(decoded.r, 1n);
  assert.equal(decoded.s, 2n);
});

test("rejects trailing bytes and malformed DER", () => {
  const valid = derSignature([1], [2]);
  assert.throws(() => decodeAwsKmsEcdsaSignature(new Uint8Array([...valid, 0])));
  assert.throws(() => decodeAwsKmsEcdsaSignature(new Uint8Array([0x30, 0x01, 0x00])));
});

test("rejects zero and out-of-range scalars", () => {
  assert.throws(() => decodeAwsKmsEcdsaSignature(derSignature([0], [2])));
  assert.throws(() => decodeAwsKmsEcdsaSignature(derSignature([1], Array(33).fill(0xff))));
});
