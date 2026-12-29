import { assertExecutionPolicy, type ExecutionPolicy, type ExecutionRequest, type ExecutionJournal } from "./execution-controller.js";

export interface Eip1193WalletProvider {
  request(args: { method: string; params?: unknown[] }): Promise<unknown>;
}
export interface EvmWalletSubmission {
  status: "SUBMITTED" | "ALREADY_SUBMITTED";
  transactionHash?: string;
}
declare global { interface Window { ethereum?: Eip1193WalletProvider; okxwallet?: Eip1193WalletProvider; } }
const CHAIN_ID_HEX = "0x1237";
const TX_HASH = /^0x[0-9a-f]{64}$/i;

export function getInjectedEvmWalletProvider(provider?: Eip1193WalletProvider): Eip1193WalletProvider {
  const injected = provider ?? (typeof window !== "undefined" ? window.ethereum ?? window.okxwallet : undefined);
  if (!injected || typeof injected.request !== "function") {
    throw new Error("No injected EIP-1193 EVM wallet provider is available in this browser");
  }
  return injected;
}

// Backwards-compatible exports; callers should use the generic EVM names.
export type OkxEip1193Provider = Eip1193WalletProvider;
export type OkxWalletSubmission = EvmWalletSubmission;
export const getInjectedOkxWalletProvider = getInjectedEvmWalletProvider;

/**
 * EVM wallet's injected EVM provider authorizes and broadcasts through
 * eth_sendTransaction. It does not return a raw signed transaction for a
 * server-side broadcaster. This adapter journals before opening confirmation.
 */
export function createEvmWalletExecutionAdapter(input: {
  provider: Eip1193WalletProvider;
  getPolicy: () => Promise<ExecutionPolicy>;
  journal: ExecutionJournal;
  treasuryAddress: string;
  now?: () => number;
}) {
  const treasury = input.treasuryAddress.toLowerCase();
  if (!/^0x[0-9a-f]{40}$/.test(treasury)) throw new Error("Invalid ABC treasury address");
  return {
    async submit(request: ExecutionRequest): Promise<EvmWalletSubmission> {
      const policy = await input.getPolicy();
      assertExecutionPolicy(policy, request, (input.now ?? Date.now)());
      if (request.chainId !== 4663) throw new Error("EVM wallet is restricted to Robinhood Chain 4663");
      const chain = await input.provider.request({ method: "eth_chainId" });
      if (String(chain).toLowerCase() !== CHAIN_ID_HEX) throw new Error("EVM wallet is not connected to Robinhood Chain 4663");
      const accounts = await input.provider.request({ method: "eth_accounts" });
      if (!Array.isArray(accounts) || !accounts.some((account) =>
        typeof account === "string" && account.toLowerCase() === treasury)) {
        throw new Error("The connected EVM wallet account is not the configured ABC treasury");
      }
      const canonical = [
        request.chainId, request.to.toLowerCase(), request.data.toLowerCase(),
        request.valueWei.toString(), request.gasLimit.toString(),
        request.maxFeePerGasWei.toString(), request.nonce.toString(),
        request.amountUsdGAtomic.toString(), request.expiresAtMs,
      ].join(":");
      const digest = await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(canonical));
      const requestHash = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
      const reservation = await input.journal.reserve(request.idempotencyKey, requestHash, request);
      if (reservation === "ALREADY_SUBMITTED") return { status: "ALREADY_SUBMITTED" };
      if (reservation === "CONFLICT") throw new Error("Execution idempotency key was reused or is awaiting reconciliation");

      let result: unknown;
      try {
        result = await input.provider.request({
          method: "eth_sendTransaction",
          params: [{
            from: treasury, to: request.to, data: request.data,
            value: "0x0", chainId: CHAIN_ID_HEX,
            nonce: "0x" + request.nonce.toString(16),
            gas: "0x" + request.gasLimit.toString(16),
            maxFeePerGas: "0x" + request.maxFeePerGasWei.toString(16),
          }],
        });
        if (typeof result !== "string" || !TX_HASH.test(result)) {
          throw new Error("EVM wallet returned an invalid transaction hash");
        }
      } catch (error) {
        // Only an explicit EIP-1193 user rejection proves that no transaction
        // was submitted. Provider/network errors can happen after broadcast;
        // keep the reservation locked for receipt reconciliation in that case.
        const code = error && typeof error === "object" && "code" in error
          ? (error as { code?: unknown }).code : undefined;
        if (code === 4001) {
          const reason = error instanceof Error ? error.message : "Wallet request rejected by user";
          await input.journal.markFailed(request.idempotencyKey, reason);
        }
        throw error;
      }

      // Do not mark this reservation FAILED if persistence fails after the
      // wallet has broadcast: the chain outcome is now ambiguous and requires
      // receipt reconciliation before any retry.
      await input.journal.markSubmitted(request.idempotencyKey, result);
      return { status: "SUBMITTED", transactionHash: result };
    },
  };
}

// Backwards-compatible alias for existing imports.
export const createOkxWalletExecutionAdapter = createEvmWalletExecutionAdapter;
