import { createEvmWalletExecutionAdapter, getInjectedEvmWalletProvider, type Eip1193WalletProvider } from "./okx-wallet-execution.js";
import type { ExecutionPolicy } from "./execution-controller.js";
import { createHttpExecutionJournal, type ExecutionJournalFetch } from "./http-execution-journal.js";

/** Fully composes the selected injected EIP-1193 provider with the private PostgreSQL journal API. */
export function createBrowserEvmWalletExecutionAdapter(input: {
  getPolicy: () => Promise<ExecutionPolicy>;
  getAccessToken: () => Promise<string | null>;
  treasuryAddress: string;
  provider?: Eip1193WalletProvider;
  endpoint?: string;
  request?: ExecutionJournalFetch;
  now?: () => number;
}) {
  const journal = createHttpExecutionJournal({
    ...(input.endpoint ? { endpoint: input.endpoint } : {}),
    getAccessToken: input.getAccessToken,
    ...(input.request ? { request: input.request } : {}),
  });
  return createEvmWalletExecutionAdapter({
    provider: input.provider ?? getInjectedEvmWalletProvider(input.provider),
    getPolicy: input.getPolicy,
    journal,
    treasuryAddress: input.treasuryAddress,
    ...(input.now ? { now: input.now } : {}),
  });
}
// Backwards-compatible alias for existing imports.
export const createBrowserOkxWalletExecutionAdapter = createBrowserEvmWalletExecutionAdapter;
