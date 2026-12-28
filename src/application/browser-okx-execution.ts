import { createOkxWalletExecutionAdapter, getInjectedOkxWalletProvider, type OkxEip1193Provider } from "./okx-wallet-execution.js";
import type { ExecutionPolicy } from "./execution-controller.js";
import { createHttpExecutionJournal, type ExecutionJournalFetch } from "./http-execution-journal.js";

/** Fully composes the injected OKX provider with the private PostgreSQL journal API. */
export function createBrowserOkxWalletExecutionAdapter(input: {
  getPolicy: () => Promise<ExecutionPolicy>;
  getAccessToken: () => Promise<string | null>;
  treasuryAddress: string;
  provider?: OkxEip1193Provider;
  endpoint?: string;
  request?: ExecutionJournalFetch;
  now?: () => number;
}) {
  const journal = createHttpExecutionJournal({
    ...(input.endpoint ? { endpoint: input.endpoint } : {}),
    getAccessToken: input.getAccessToken,
    ...(input.request ? { request: input.request } : {}),
  });
  return createOkxWalletExecutionAdapter({
    provider: input.provider ?? getInjectedOkxWalletProvider(),
    getPolicy: input.getPolicy,
    journal,
    treasuryAddress: input.treasuryAddress,
    ...(input.now ? { now: input.now } : {}),
  });
}