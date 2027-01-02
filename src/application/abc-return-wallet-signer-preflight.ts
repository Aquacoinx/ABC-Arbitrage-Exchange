import type { Address } from "viem";
import { createPrivateKeyDigestSigner } from "./private-key-digest-signer.js";

export type AbcReturnWalletSignerPreflight =
  | { status: "VERIFIED"; address: string }
  | { status: "NOT_CONFIGURED" }
  | { status: "MISMATCH" };

/** Derives the configured key's public address without signing or broadcasting a transaction. */
export function verifyAbcReturnWalletSigner(
  privateKey: string | undefined,
  expectedAddress: Address,
): AbcReturnWalletSignerPreflight {
  if (!privateKey) return { status: "NOT_CONFIGURED" };
  try {
    const signer = createPrivateKeyDigestSigner({ privateKey, expectedAddress });
    return { status: "VERIFIED", address: signer.address.toLowerCase() };
  } catch {
    return { status: "MISMATCH" };
  }
}
