import test from "node:test";
import assert from "node:assert/strict";
// @ts-expect-error Browser JavaScript module is exercised directly by the Node test suite.
import { createTreasuryOkxPayoutAdapter } from "../../web/assets/treasury-okx-payout.js";

const treasury = "0xdd9bf2400f154f5fe67ea0c553652beb53b478b1";

test("legacy Treasury EOA payout route fails closed before wallet or journal access", async () => {
  const calls: string[] = [];
  const adapter = createTreasuryOkxPayoutAdapter({
    treasuryAddress: treasury,
    provider: { async request({ method }: { method: string }) { calls.push("wallet:" + method); return null; } },
    getAccessToken: async () => "unused",
    request: async () => {
      calls.push("journal");
      return new Response(JSON.stringify({ status: "RESERVED" }), { status: 200 });
    },
  });

  await assert.rejects(
    adapter.submit({
      quoteId: "00000000-0000-4000-8000-000000000301",
      participantWallet: "0x00000000000000000000000000000000000000ab",
      amountUsdGAtomic: "1000000",
    }),
    /Direct Treasury EOA USDG payouts are disabled/
  );
  assert.deepEqual(calls, []);
});

test("legacy payout adapter rejects invalid Treasury or non-USDG configuration", () => {
  assert.throws(
    () => createTreasuryOkxPayoutAdapter({ treasuryAddress: "not-an-address" }),
    /Invalid ABC treasury/
  );
  assert.throws(
    () => createTreasuryOkxPayoutAdapter({
      treasuryAddress: treasury,
      quoteAssetAddress: "0x1111111111111111111111111111111111111111",
    }),
    /Invalid ABC treasury/
  );
});
