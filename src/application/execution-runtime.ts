import { createControlledExecutor, type BroadcasterAdapter, type ExecutionPolicy, type SignerAdapter } from "./execution-controller.js";
import { createPostgresExecutionJournal } from "./postgres-execution-journal.js";
import type { SqlPool } from "./quote-issuer.js";

/**
 * Production composition root for the guarded executor. The caller must still
 * supply the independently managed signer, RPC broadcaster and live policy
 * source. No environment defaults or key material are created here.
 */
export function createPostgresControlledExecutor(input: {
  pool: SqlPool;
  getPolicy: () => Promise<ExecutionPolicy>;
  signer: SignerAdapter;
  broadcaster: BroadcasterAdapter;
  now?: () => number;
}) {
  return createControlledExecutor({
    getPolicy: input.getPolicy,
    signer: input.signer,
    broadcaster: input.broadcaster,
    journal: createPostgresExecutionJournal(input.pool),
    ...(input.now ? { now: input.now } : {}),
  });
}
