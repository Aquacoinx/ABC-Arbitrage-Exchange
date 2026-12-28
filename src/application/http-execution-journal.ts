import type { ExecutionJournal } from "./execution-controller.js";

export interface ExecutionJournalFetch {
  (input: string, init?: RequestInit): Promise<Response>;
}

/** Browser-side bridge to the private, treasury-wallet-authenticated journal API. */
export function createHttpExecutionJournal(input: {
  endpoint?: string;
  getAccessToken: () => Promise<string | null>;
  request?: ExecutionJournalFetch;
}): ExecutionJournal {
  const endpoint = input.endpoint ?? "/api/treasury/execution-journal";
  const request = input.request ?? fetch;
  async function call(body: Record<string, unknown>): Promise<Record<string, unknown>> {
    const token = await input.getAccessToken();
    if (!token) throw new Error("A current OKX treasury wallet session is required");
    const response = await request(endpoint, {
      method: "POST",
      headers: { authorization: "Bearer " + token, "content-type": "application/json" },
      body: JSON.stringify(body),
      cache: "no-store",
    });
    let result: unknown;
    try { result = await response.json(); } catch { throw new Error("Execution journal returned an invalid response"); }
    if (!response.ok || !result || typeof result !== "object") {
      const message = result && typeof result === "object" && "error" in result && typeof result.error === "string"
        ? result.error : "Execution journal request failed";
      throw new Error(message);
    }
    return result as Record<string, unknown>;
  }
  return {
    async reserve(key, requestHash, request) {
      const result = await call({ action: "reserve", idempotencyKey: key, requestHash, request: { chainId: request.chainId, to: request.to, data: request.data, valueWei: request.valueWei.toString(), gasLimit: request.gasLimit.toString(), maxFeePerGasWei: request.maxFeePerGasWei.toString(), nonce: request.nonce.toString(), amountUsdGAtomic: request.amountUsdGAtomic.toString(), expiresAtMs: request.expiresAtMs, idempotencyKey: request.idempotencyKey } });
      if (result.status === "RESERVED" || result.status === "ALREADY_SUBMITTED" || result.status === "CONFLICT") return result.status;
      throw new Error("Execution journal returned an unknown reservation status");
    },
    async markSubmitted(key, transactionHash) {
      const result = await call({ action: "submitted", idempotencyKey: key, transactionHash });
      if (result.status !== "SUBMITTED") throw new Error("Execution journal did not confirm transaction submission");
    },
    async markFailed(key, reason) {
      const result = await call({ action: "failed", idempotencyKey: key, reason: reason.slice(0, 2000) });
      if (result.status !== "FAILED") throw new Error("Execution journal did not confirm failed submission");
    },
  };
}