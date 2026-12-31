import test from "node:test";
import assert from "node:assert/strict";
// @ts-expect-error Browser JavaScript module is exercised directly by the Node test suite.
import { createTreasuryOkxPayoutAdapter } from "../../web/assets/treasury-okx-payout.js";

const treasury = "0xdd9bf2400f154f5fe67ea0c553652beb53b478b1";
const participant = "0x00000000000000000000000000000000000000ab";
const quoteId = "00000000-0000-4000-8000-000000000301";
const transactionHash = "0x" + "a".repeat(64);

function setup(overrides: Record<string, unknown> = {}) {
  const events: string[] = [];
  const journalCalls: Array<Record<string, unknown>> = [];
  const provider = {
    async request({ method, params }: { method: string; params?: unknown[] }) {
      events.push("wallet:" + method);
      if (method === "eth_accounts") return [treasury];
      if (method === "eth_chainId") return "0x1237";
      if (method === "eth_call") {
        const call = params?.[0] as Record<string, unknown>;
        assert.equal(call.to, "0x5fc5360d0400a0fd4f2af552add042d716f1d168");
        assert.equal(String(call.data).slice(0, 10), "0x70a08231");
        return "0xbebc200";
      }
      if (method === "eth_getTransactionCount") return "0x7";
      if (method === "eth_gasPrice") return "0x3b9aca00";
      if (method === "eth_estimateGas") {
        assert.equal((params?.[0] as Record<string, unknown>).to, "0x5fc5360d0400a0fd4f2af552add042d716f1d168");
        return "0x186a0";
      }
      if (method === "eth_sendTransaction") return transactionHash;
      throw new Error("Unexpected wallet method " + method);
    }
  };
  const request = async (_url: string, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    journalCalls.push(body);
    events.push("journal:" + String(body.action));
    const status = body.action === "reserve" ? "RESERVED" :
      body.action === "submitted" ? "SUBMITTED" : "FAILED";
    return new Response(JSON.stringify({ status }), { status: 200 });
  };
  const adapter = createTreasuryOkxPayoutAdapter({
    provider,
    getAccessToken: async () => "treasury-session",
    request,
    treasuryAddress: treasury,
    now: () => 1_000_000,
    uuid: () => "00000000-0000-4000-8000-000000000302",
    crypto: globalThis.crypto,
    ...overrides
  });
  return { adapter, events, journalCalls, provider };
}

test("OKX payout reserves exact USDG transfer terms before wallet confirmation and journals the hash", async () => {
  const { adapter, events, journalCalls } = setup();
  const result = await adapter.submit({
    quoteId, participantWallet: participant, amountUsdGAtomic: "105000000"
  });
  assert.equal(result.status, "SUBMITTED");
  assert.equal(result.transactionHash, transactionHash);
  assert.deepEqual(events.slice(-3), [
    "journal:reserve", "wallet:eth_sendTransaction", "journal:submitted"
  ]);
  const reservation = journalCalls[0]!;
  assert.match(String(reservation.idempotencyKey), /^abc-payout:/);
  const request = reservation.request as Record<string, unknown>;
  assert.equal(request.chainId, 4663);
  assert.equal(request.to, "0x5fc5360d0400a0fd4f2af552add042d716f1d168");
  assert.equal(request.amountUsdGAtomic, "105000000");
  assert.equal(request.nonce, "7");
  assert.equal(request.gasLimit, "120000");
  assert.equal(request.expiresAtMs, 1_045_000);
  assert.equal((journalCalls[1] as Record<string, unknown>).transactionHash, transactionHash);
});

test("OKX payout refuses wrong chain before reserving or opening a transaction prompt", async () => {
  const { adapter, journalCalls } = setup({
    provider: {
      async request({ method }: { method: string }) {
        if (method === "eth_accounts") return [treasury];
        if (method === "eth_chainId") return "0x1";
        throw new Error("Unexpected wallet method " + method);
      }
    }
  });
  await assert.rejects(
    adapter.submit({ quoteId, participantWallet: participant, amountUsdGAtomic: "1000000" }),
    /Robinhood Chain/
  );
  assert.equal(journalCalls.length, 0);
});

test("disabled server execution policy blocks the OKX prompt", async () => {
  const { adapter, journalCalls } = setup({
    request: async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      journalCalls.push(body);
      return new Response(JSON.stringify({ error: "ABC_EXECUTION_DISABLED" }), { status: 423 });
    }
  });
  await assert.rejects(
    adapter.submit({ quoteId, participantWallet: participant, amountUsdGAtomic: "1000000" }),
    /ABC_EXECUTION_DISABLED/
  );
  assert.equal(journalCalls.length, 1);
  assert.equal(journalCalls[0]!.action, "reserve");
});

test("explicit OKX user rejection is journaled as failed so a fresh attempt can be made", async () => {
  const { adapter, journalCalls } = setup({
    provider: {
      async request({ method }: { method: string }) {
        if (method === "eth_accounts") return [treasury];
        if (method === "eth_chainId") return "0x1237";
        if (method === "eth_call") return "0xbebc200";
        if (method === "eth_getTransactionCount") return "0x7";
        if (method === "eth_gasPrice") return "0x3b9aca00";
        if (method === "eth_estimateGas") return "0x186a0";
        if (method === "eth_sendTransaction") throw Object.assign(new Error("User rejected"), { code: 4001 });
        throw new Error("Unexpected wallet method " + method);
      }
    }
  });
  await assert.rejects(
    adapter.submit({ quoteId, participantWallet: participant, amountUsdGAtomic: "1000000" }),
    /User rejected/
  );
  assert.deepEqual(journalCalls.map(call => call.action), ["reserve", "failed"]);
});

test("ambiguous OKX provider failure stays reserved and is never marked failed", async () => {
  const { adapter, journalCalls } = setup({
    provider: {
      async request({ method }: { method: string }) {
        if (method === "eth_accounts") return [treasury];
        if (method === "eth_chainId") return "0x1237";
        if (method === "eth_call") return "0xbebc200";
        if (method === "eth_getTransactionCount") return "0x7";
        if (method === "eth_gasPrice") return "0x3b9aca00";
        if (method === "eth_estimateGas") return "0x186a0";
        if (method === "eth_sendTransaction") throw new Error("Provider connection lost");
        throw new Error("Unexpected wallet method " + method);
      }
    }
  });
  await assert.rejects(
    adapter.submit({ quoteId, participantWallet: participant, amountUsdGAtomic: "1000000" }),
    /Provider connection lost/
  );
  assert.deepEqual(journalCalls.map(call => call.action), ["reserve"]);
});


test("payout preparation does not read Treasury USDG balance and journals the authorized transfer", async () => {
  const { adapter, journalCalls, events } = setup({
    provider: {
      async request({ method, params }: { method: string; params?: unknown[] }) {
        events.push("wallet:" + method);
        if (method === "eth_accounts") return [treasury];
        if (method === "eth_chainId") return "0x1237";
        if (method === "eth_getTransactionCount") return "0x7";
        if (method === "eth_gasPrice") return "0x3b9aca00";
        if (method === "eth_estimateGas") return "0x186a0";
        if (method === "eth_sendTransaction") return transactionHash;
        throw new Error("Unexpected wallet method " + method);
      }
    }
  });
  const result = await adapter.submit({
    quoteId, participantWallet: participant, amountUsdGAtomic: "100000000"
  });
  assert.equal(result.status, "SUBMITTED");
  assert.deepEqual(journalCalls.map(call => call.action), ["reserve", "submitted"]);
  assert.equal(events.includes("wallet:eth_call"), false);
  assert.equal(events.includes("wallet:eth_sendTransaction"), true);
});
