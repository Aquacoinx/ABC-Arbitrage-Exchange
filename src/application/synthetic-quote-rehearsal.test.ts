import test from "node:test";
import assert from "node:assert/strict";
import { ABC_SYNTHETIC_QUOTE_FIXTURE, createSyntheticQuoteRehearsalHandler } from "./synthetic-quote-rehearsal.js";

test("synthetic quote API issues a clearly labelled, non-executable test quote", async () => {
  const handler = createSyntheticQuoteRehearsalHandler();
  const response = await handler(new Request("https://local.test/api/test/quote", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ fixtureId: ABC_SYNTHETIC_QUOTE_FIXTURE.id }),
  }));
  const body = await response.json() as {
    label: string; executionEnabled: boolean; marketEvidence: string;
    quote: { netReturnUsdGAtomic: string; netReturnBps: string };
    syntheticTreasury: { totalProjectReceiptUsdGAtomic: string; buybackAllocatedUsdGAtomic: string; operationsAllocatedUsdGAtomic: string; committedUsdGAtomic: string };
  };
  assert.equal(response.status, 200);
  assert.equal(body.label, "TEST_ONLY_SYNTHETIC_DATA");
  assert.equal(body.executionEnabled, false);
  assert.equal(body.marketEvidence, "NOT_USED");
  assert.equal(body.quote.netReturnUsdGAtomic, "300");
  assert.equal(body.quote.netReturnBps, "300");
  assert.deepEqual(body.syntheticTreasury, {
    totalProjectReceiptUsdGAtomic: "100000",
    buybackAllocatedUsdGAtomic: "80000",
    operationsAllocatedUsdGAtomic: "20000",
    committedUsdGAtomic: "10300",
  });
});

test("synthetic quote API rejects unknown fixtures and non-POST methods", async () => {
  const handler = createSyntheticQuoteRehearsalHandler();
  const unknown = await handler(new Request("https://local.test/api/test/quote", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ fixtureId: "real-market" }),
  }));
  assert.equal(unknown.status, 400);
  const get = await handler(new Request("https://local.test/api/test/quote"));
  assert.equal(get.status, 405);
});
