import test from "node:test";
import assert from "node:assert/strict";
import { createBrowserEvmWalletExecutionAdapter } from "./browser-metamask-execution.js";
import type { ExecutionPolicy, ExecutionRequest } from "./execution-controller.js";

const treasury = "0x7d2fdbd9d99287c866f97fa161469ce828f52dfa";
const target = "0x1111111111111111111111111111111111111111";
const policy: ExecutionPolicy = {
  environment: "production", chainId: 4663, executionEnabled: true, signingEnabled: true,
  broadcastingEnabled: true, quoteIssuanceEnabled: true, emergencyPaused: false,
  maxGasLimit: 300000n, maxFeePerGasWei: 2000000000n, maxPriorityFeePerGasWei: 500000000n,
  maxUsdGPerTransactionAtomic: 2000000n, allowedTargets: [target],
  allowedFunctionSelectors: ["0x12345678"],
};
const request: ExecutionRequest = {
  chainId: 4663, to: target, data: "0x12345678aabb", valueWei: 0n, gasLimit: 250000n,
  maxFeePerGasWei: 1000000000n, maxPriorityFeePerGasWei: 100000000n, nonce: 7n, amountUsdGAtomic: 1000000n,
  expiresAtMs: 2000000, idempotencyKey: "abc-evm-execution-key-0001",
};

test("MetaMask browser composition journals through the protected API before wallet broadcast", async () => {
  const actions: string[] = [];
  const adapter = createBrowserEvmWalletExecutionAdapter({
    provider: { async request({ method }) {
      if (method === "eth_chainId") return "0x1237";
      if (method === "eth_accounts") return [treasury];
      if (method === "eth_sendTransaction") { actions.push("wallet"); return "0x" + "a".repeat(64); }
      throw new Error("unexpected method");
    } },
    getPolicy: async () => policy,
    getAccessToken: async () => "treasury-session",
    treasuryAddress: treasury,
    now: () => 1000000,
    request: async (_url, init) => {
      const body = JSON.parse(String(init?.body)) as { action: string };
      actions.push("journal:" + body.action);
      const status = body.action === "reserve" ? "RESERVED" : "SUBMITTED";
      return new Response(JSON.stringify({ status }), { status: 200 });
    },
  });
  const result = await adapter.submit(request);
  assert.equal(result.status, "SUBMITTED");
  assert.deepEqual(actions, ["journal:reserve", "wallet", "journal:submitted"]);
});