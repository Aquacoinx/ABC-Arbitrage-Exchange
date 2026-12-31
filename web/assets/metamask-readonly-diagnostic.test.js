import test from "node:test";
import assert from "node:assert/strict";
import { connectMetaMaskReadOnly, runMetaMaskReadOnlyDiagnostic, getMetaMaskInjectedProvider, testMetaMask7702Signing } from "./metamask-readonly-diagnostic.js";

const ACCOUNT = "0xdd9bf2400f154f5fe67ea0c553652beb53b478b1";

function mockProvider(overrides = {}) {
  const calls = [];
  const provider = {
    isMetaMask: true,
    async request(args) {
      calls.push(args.method);
      if (args.method === "eth_chainId") return "0x1237";
      if (args.method === "eth_accounts") return [ACCOUNT];
      if (args.method === "eth_requestAccounts") return [ACCOUNT];
      if (args.method === "net_version") return "4663";
      if (args.method === "eth_getCode") return "0x";
      throw Object.assign(new Error("Unexpected or unsafe RPC method: " + args.method), { code: -32601 });
    },
    ...overrides,
  };
  return { provider, calls };
}

test("selects the MetaMask provider from an EIP-6963-style provider list", () => {
  const other = { isMetaMask: false, request() {} };
  const metamask = { isMetaMask: true, request() {} };
  assert.equal(getMetaMaskInjectedProvider({ ethereum: { providers: [other, metamask] } }), metamask);
});

test("explicit connect asks only for account sharing and returns the provider", async () => {
  const { provider, calls } = mockProvider();
  const result = await connectMetaMaskReadOnly({ provider });
  assert.equal(result.connected, true);
  assert.deepEqual(result.accounts, [ACCOUNT]);
  assert.equal(result.provider, provider);
  assert.deepEqual(calls, ["eth_requestAccounts"]);
});

test("connect handles an empty account response without treating it as connected", async () => {
  const { provider, calls } = mockProvider({ async request(args) { calls.push(args.method); return []; } });
  const result = await connectMetaMaskReadOnly({ provider });
  assert.equal(result.connected, false);
  assert.deepEqual(result.accounts, []);
  assert.deepEqual(calls, ["eth_requestAccounts"]);
});

test("diagnostic reads chain, already-authorized accounts and code only", async () => {
  const { provider, calls } = mockProvider();
  const result = await runMetaMaskReadOnlyDiagnostic({ provider, expectedAccount: ACCOUNT });
  assert.equal(result.providerFound, true);
  assert.equal(result.chainMatches, true);
  assert.equal(result.expectedAccountMatches, true);
  assert.equal(result.accountCodeStatus, "EOA_NOT_DELEGATED");
  assert.equal(result.signingCapability, "NOT_PROBED");
  assert.equal(result.broadcastAttempted, false);
  assert.deepEqual(calls, ["eth_chainId", "eth_accounts", "net_version", "eth_getCode"]);
  assert.equal(calls.some((method) => /sign|send|switch|requestAccounts/i.test(method)), false);
});

test("detects an existing EIP-7702 delegation designator without signing", async () => {
  const target = "0x63c0c19a282a1b52b07dd5a65b58948a07dae32b";
  const { provider } = mockProvider({
    async request(args) {
      if (args.method === "eth_getCode") return "0xef0100" + target.slice(2);
      if (args.method === "eth_chainId") return "0x1237";
      if (args.method === "eth_accounts") return [ACCOUNT];
      if (args.method === "net_version") return "4663";
      throw new Error("unexpected call");
    },
  });
  const result = await runMetaMaskReadOnlyDiagnostic({ provider, expectedAccount: ACCOUNT });
  assert.equal(result.accountCodeStatus, "EIP7702_DELEGATED");
  assert.equal(result.delegationTarget, target);
  assert.equal(result.broadcastAttempted, false);
});

test("fails closed on the wrong chain and does not inspect code", async () => {
  const { provider, calls } = mockProvider({
    async request(args) {
      calls.push(args.method);
      if (args.method === "eth_chainId") return "0x1";
      if (args.method === "eth_accounts") return [ACCOUNT];
      if (args.method === "net_version") return "1";
      throw new Error("unexpected call");
    },
  });
  const result = await runMetaMaskReadOnlyDiagnostic({ provider, expectedAccount: ACCOUNT });
  assert.equal(result.chainMatches, false);
  assert.equal(result.accountCodeStatus, "NOT_CHECKED");
  assert.equal(calls.includes("eth_getCode"), false);
});

test("does not prompt for account access when MetaMask is absent", async () => {
  const result = await runMetaMaskReadOnlyDiagnostic({ root: {} });
  assert.equal(result.providerFound, false);
  assert.equal(result.broadcastAttempted, false);
});

test("does not inspect an unrelated account when the configured Treasury is absent", async () => {
  const { provider, calls } = mockProvider({
    async request(args) {
      calls.push(args.method);
      if (args.method === "eth_chainId") return "0x1237";
      if (args.method === "eth_accounts") return ["0x0000000000000000000000000000000000000001"];
      if (args.method === "net_version") return "4663";
      throw new Error("unexpected call");
    },
  });
  const result = await runMetaMaskReadOnlyDiagnostic({ provider, expectedAccount: ACCOUNT });
  assert.equal(result.expectedAccountMatches, false);
  assert.equal(result.accountCodeStatus, "NOT_CHECKED");
  assert.equal(calls.includes("eth_getCode"), false);
});

const DELEGATE = "0x63c0c19a282a1b52b07dd5a65b58948a07dae32b";

test("EIP-7702 signing test requests one exact existing-delegate authorization and discards signature", async () => {
  const calls = [];
  const provider = {
    isMetaMask: true,
    async request(args) {
      calls.push(args);
      if (args.method === "eth_chainId") return "0x1237";
      if (args.method === "eth_accounts") return [ACCOUNT];
      if (args.method === "eth_getCode") return "0xef0100" + DELEGATE.slice(2);
      if (args.method === "eth_getTransactionCount") return "0x2a";
      if (args.method === "eth_signAuthorization") return "0x" + "ab".repeat(65);
      throw new Error("Unexpected RPC method " + args.method);
    },
  };
  const result = await testMetaMask7702Signing({ provider, expectedAccount: ACCOUNT, expectedTarget: DELEGATE });
  assert.equal(result.signingCapability, "SUPPORTED_SIGNATURE_RETURNED");
  assert.equal(result.nonce, 42);
  assert.equal(result.signatureExposed, false);
  assert.equal(result.authorizationBroadcast, false);
  assert.equal(result.transactionBroadcast, false);
  assert.equal(calls.at(-1).method, "eth_signAuthorization");
  assert.deepEqual(calls.at(-1).params, [ACCOUNT, { chainId: 4663, address: DELEGATE, nonce: 42 }]);
  assert.deepEqual(calls.map((call) => call.method), [
    "eth_chainId", "eth_accounts", "eth_getCode", "eth_getTransactionCount", "eth_signAuthorization"
  ]);
});

test("EIP-7702 signing test fails closed if delegation target differs", async () => {
  const calls = [];
  const provider = {
    async request(args) {
      calls.push(args.method);
      if (args.method === "eth_chainId") return "0x1237";
      if (args.method === "eth_accounts") return [ACCOUNT];
      if (args.method === "eth_getCode") return "0xef0100" + "0000000000000000000000000000000000000001";
      throw new Error("Unexpected RPC method");
    },
  };
  await assert.rejects(
    testMetaMask7702Signing({ provider, expectedAccount: ACCOUNT, expectedTarget: DELEGATE }),
    /delegation does not match/
  );
  assert.equal(calls.includes("eth_signAuthorization"), false);
});

test("EIP-7702 signing test makes no fallback request when wallet does not support it", async () => {
  const calls = [];
  const provider = {
    async request(args) {
      calls.push(args.method);
      if (args.method === "eth_chainId") return "0x1237";
      if (args.method === "eth_accounts") return [ACCOUNT];
      if (args.method === "eth_getCode") return "0xef0100" + DELEGATE.slice(2);
      if (args.method === "eth_getTransactionCount") return "0x0";
      if (args.method === "eth_signAuthorization") {
        throw Object.assign(new Error("Method not supported"), { code: 4200 });
      }
      throw new Error("Unexpected or unsafe RPC method");
    },
  };
  await assert.rejects(
    testMetaMask7702Signing({ provider, expectedAccount: ACCOUNT, expectedTarget: DELEGATE }),
    /Method not supported/
  );
  assert.deepEqual(calls, [
    "eth_chainId", "eth_accounts", "eth_getCode", "eth_getTransactionCount", "eth_signAuthorization"
  ]);
});
