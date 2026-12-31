import { SignCommand, type KMSClient } from "@aws-sdk/client-kms";
import { recoverAddress, type Address, type Hex } from "viem";

const SECP256K1_ORDER = BigInt("0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141");
const SECP256K1_HALF_ORDER = SECP256K1_ORDER / 2n;

function readDerLength(bytes: Uint8Array, offset: number): { length: number; next: number } {
  const first = bytes[offset];
  if (first === undefined) throw new Error("KMS returned a truncated DER signature");
  if (first < 0x80) return { length: first, next: offset + 1 };
  const count = first & 0x7f;
  if (count === 0 || count > 2 || offset + count >= bytes.length) {
    throw new Error("KMS returned an invalid DER length");
  }
  let length = 0;
  for (let i = 1; i <= count; i++) length = (length << 8) | bytes[offset + i]!;
  if (length < 0x80) throw new Error("KMS returned a non-canonical DER length");
  return { length, next: offset + count + 1 };
}

function readDerInteger(bytes: Uint8Array, offset: number): { value: bigint; next: number } {
  if (bytes[offset] !== 0x02) throw new Error("KMS ECDSA signature is missing an INTEGER");
  const size = readDerLength(bytes, offset + 1);
  const end = size.next + size.length;
  if (size.length < 1 || end > bytes.length) throw new Error("KMS returned a truncated ECDSA INTEGER");
  const raw = bytes.slice(size.next, end);
  if ((raw[0]! & 0x80) !== 0 || (raw.length > 1 && raw[0] === 0 && (raw[1]! & 0x80) === 0)) {
    throw new Error("KMS returned a non-canonical ECDSA INTEGER");
  }
  let value = 0n;
  for (const byte of raw) value = (value << 8n) | BigInt(byte);
  if (value <= 0n || value >= SECP256K1_ORDER) throw new Error("KMS returned an out-of-range ECDSA scalar");
  return { value, next: end };
}

/** Strictly decodes the ASN.1 DER ECDSA signature returned by AWS KMS. */
export function decodeAwsKmsEcdsaSignature(der: Uint8Array): { r: bigint; s: bigint } {
  if (der.length < 8 || der[0] !== 0x30) throw new Error("KMS returned an invalid DER ECDSA sequence");
  const sequence = readDerLength(der, 1);
  if (sequence.next + sequence.length !== der.length) throw new Error("KMS DER sequence length does not match");
  const r = readDerInteger(der, sequence.next);
  const s = readDerInteger(der, r.next);
  if (s.next !== der.length) throw new Error("KMS DER signature contains trailing data");
  return { r: r.value, s: s.value };
}

function scalarHex(value: bigint): string {
  return value.toString(16).padStart(64, "0");
}

export interface DigestSigner {
  signDigest(digest: Hex): Promise<Hex>;
}

/**
 * AWS KMS secp256k1 signer for EIP-712 digests.
 * The private key remains in KMS. The returned signature is Ethereum's
 * r || s || v format and is accepted only if it recovers the configured signer.
 */
export function createAwsKmsEip712Signer(input: {
  client: Pick<KMSClient, "send">;
  keyId: string;
  expectedAddress: Address;
}): DigestSigner {
  if (!input.keyId.trim()) throw new Error("AWS KMS key ID is required");
  if (!/^0x[0-9a-f]{40}$/i.test(input.expectedAddress)) throw new Error("Expected KMS signer address is invalid");

  return {
    async signDigest(digest: Hex): Promise<Hex> {
      if (!/^0x[0-9a-f]{64}$/i.test(digest)) throw new Error("EIP-712 digest must be exactly 32 bytes");
      const result = await input.client.send(new SignCommand({
        KeyId: input.keyId,
        Message: Buffer.from(digest.slice(2), "hex"),
        MessageType: "DIGEST",
        SigningAlgorithm: "ECDSA_SHA_256",
      }));
      if (!(result.Signature instanceof Uint8Array)) throw new Error("AWS KMS did not return an ECDSA signature");
      const { r, s: rawS } = decodeAwsKmsEcdsaSignature(result.Signature);
      const s = rawS > SECP256K1_HALF_ORDER ? SECP256K1_ORDER - rawS : rawS;
      const compact = (parity: 0 | 1): Hex =>
        `0x${scalarHex(r)}${scalarHex(s)}${(27 + parity).toString(16)}` as Hex;

      for (const parity of [0, 1] as const) {
        const signature = compact(parity);
        const recovered = await recoverAddress({ hash: digest, signature });
        if (recovered.toLowerCase() === input.expectedAddress.toLowerCase()) return signature;
      }
      throw new Error("AWS KMS signature does not recover the configured Treasury policy signer");
    },
  };
}
