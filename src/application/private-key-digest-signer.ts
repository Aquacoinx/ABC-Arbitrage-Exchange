import { privateKeyToAccount } from "viem/accounts";
import { recoverAddress, type Address, type Hex } from "viem";

export interface DigestSigner {
  readonly address: Address;
  signDigest(digest: Hex): Promise<Hex>;
}

/**
 * Local secp256k1 signer backed by a dedicated runtime secret.
 * The private key is never returned or logged; derived address and every
 * signature are checked against the independently configured address.
 */
export function createPrivateKeyDigestSigner(input: {
  privateKey: string;
  expectedAddress: Address;
}): DigestSigner {
  if (!/^0x[0-9a-f]{64}$/i.test(input.privateKey)) {
    throw new Error("Signer private key must be a 32-byte hex value");
  }
  if (!/^0x[0-9a-f]{40}$/i.test(input.expectedAddress)) {
    throw new Error("Expected signer address is invalid");
  }
  const account = privateKeyToAccount(input.privateKey as Hex);
  if (account.address.toLowerCase() !== input.expectedAddress.toLowerCase()) {
    throw new Error("Private key does not derive the configured signer address");
  }
  return {
    address: account.address,
    async signDigest(digest: Hex): Promise<Hex> {
      if (!/^0x[0-9a-f]{64}$/i.test(digest)) {
        throw new Error("Signing digest must be exactly 32 bytes");
      }
      const signature = await account.sign({ hash: digest });
      const recovered = await recoverAddress({ hash: digest, signature });
      if (recovered.toLowerCase() !== account.address.toLowerCase()) {
        throw new Error("Signature does not recover the configured signer address");
      }
      return signature;
    },
  };
}
