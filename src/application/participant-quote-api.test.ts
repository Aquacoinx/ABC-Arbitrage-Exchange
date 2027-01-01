import test from "node:test";
import assert from "node:assert/strict";
import {
  createParticipantQuoteHandler,
  type QuoteApiDependencies,
  type TrustedCycleQuoteEvidence,
  type QuoteMarketConfiguration,
} from "./participant-quote-api.js";
import type { PersistentQuote, PersistentQuoteRequest } from "./quote-issuer.js";

const configuration: QuoteMarketConfiguration = {
  chainId: 4663,
  protocolVersion: "verified-version",
  poolType: "verified-pool-type",
  tokenAddress: "0x0000000000000000000000000000000000000001",
  poolAddress: "0x8366a39cc670b4001a1121b8f6a443a643e40951",
  poolId: "0xd37ed2da511a5254d49980ffc7ed2337b02e6bb5a79588d4838cd1a05fb3361a",
  hookAddress: "0xb496109611aafb4f4b3792fff19f7bc80e5d65cc",
  quoteAssetAddress: "0x0000000000000000000000000000000000000003",
  tokenDecimals: 18,
  quoteAssetDecimals: 6,
};

const evidence: TrustedCycleQuoteEvidence = {
  source: "PONS_FAMILY",
  ...configuration,
  inputUsdGAtomic: 100n,
  expectedAbcOutputAtomic: 1_000n,
  minimumAbcOutputAtomic: 990n,
  expectedUsdGReturnAtomic: 106n,
  minimumUsdGReturnAtomic: 105n,
  executionCostsUsdGAtomic: 2n,
  priceImpactBps: 50n,
  availableDepthUsdGAtomic: 1_000n,
  treasuryBalanceUsdGAtomic: 1_000n,
  observedAtMs: 9_500,
  expiresAtMs: 20_000,
  poolIdentityVerified: true,
  hookFeeConfiguration: {
    creatorTaxBps: 200,
    protocolFeeShareBps: 3000,
    hookFeeBps: 100,
    creatorFeeBps: 270,
    protocolFeeBps: 30,
    buybackBurnBps: 5000,
    maxInternalPriceImpactBps: 300,
    buybackEnabled: false,
    buybackVestingSeconds: 157680000n,
  },
  executionCostEvidence: {
    gasUnits: "313079",
    gasPriceWei: "20004000",
    ethUsdAnswer: "157650558944",
    ethUsdUpdatedAt: "1798283477",
    usdgUsdAnswer: "99999000",
    usdgUsdUpdatedAt: "1798214778",
    safetyMultiplier: "2",
  },
};

const policy = {
  quote: {
    maxRolling24hUsdGAtomic: 10_000n,
    minimumNetReturnBps: 200n,
    maximumNetReturnBps: 500n,
    maximumQuoteTtlMs: 5_000,
  },
  maximumEvidenceAgeMs: 2_000,
  maximumPriceImpactBps: 100n,
  minimumDepthMultipleBps: 10_000n,
};

const queueEntryId = "00000000-0000-4000-8000-000000000010";
const idempotencyKey = "00000000-0000-4000-8000-000000000011";

function makePool(connectCount: { value: number } = { value: 0 }) {
  return {
    async connect() {
      connectCount.value += 1;
      return {
        async query<Row>() {
          return { rows: [{ wallet_address: "0x00000000000000000000000000000000000000ab" }] as unknown as Row[], rowCount: 1 };
        },
        release() {},
      };
    },
  };
}

function makeQuote(request: PersistentQuoteRequest): PersistentQuote {
  return {
    id: request.id,
    wallet: request.wallet,
    purchaseCostUsdG: request.purchaseCostUsdG,
    buybackAmountUsdG: request.buybackAmountUsdG,
    abcQuantityAtomic: request.abcQuantityAtomic,
    issuedAt: new Date(10_000),
    expiresAt: new Date(15_000),
    netReturnUsdG: request.buybackAmountUsdG - request.purchaseCostUsdG - request.executionCostsUsdG,
    netReturnBps: (request.buybackAmountUsdG - request.purchaseCostUsdG - request.executionCostsUsdG) * 10_000n / request.purchaseCostUsdG,
  };
}

function dependencies(overrides: Partial<QuoteApiDependencies> = {}) {
  const calls: { issued: PersistentQuoteRequest[]; db: { value: number }; provider: { value: number } } = {
    issued: [], db: { value: 0 }, provider: { value: 0 },
  };
  const base: QuoteApiDependencies = {
    pool: makePool(calls.db),
    verifyAccessToken: async (token) => token === "valid" ? { id: "00000000-0000-4000-8000-000000000001" } : null,
    provider: {
      async readCycleEvidence(_configuration, amount) {
        calls.provider.value += 1;
        assert.equal(amount, 100n);
        return evidence;
      },
    },
    configuration,
    policy,
    issueQuote: async (request) => { calls.issued.push(request); return makeQuote(request); },
    now: () => 10_000,
  };
  return { value: { ...base, ...overrides }, calls };
}

function request(body: Record<string, unknown> = { queueEntryId, inputUsdGAtomic: "100" }) {
  return new Request("https://example.invalid/api/participant/quote", {
    method: "POST",
    headers: {
      authorization: "Bearer valid",
      "idempotency-key": idempotencyKey,
      "content-type": "application/json",
    },
    body: JSON.stringify(body),
  });
}

test("requires a verified Supabase session before touching database or provider", async () => {
  const { value, calls } = dependencies();
  const response = await createParticipantQuoteHandler(value)(new Request("https://example.invalid", {
    method: "POST", headers: { "idempotency-key": idempotencyKey },
    body: JSON.stringify({ queueEntryId, inputUsdGAtomic: "100" }),
  }));
  assert.equal(response.status, 401);
  assert.equal(calls.db.value, 0);
  assert.equal(calls.provider.value, 0);
});

test("fails closed when the trusted provider adapter is absent", async () => {
  const { value, calls } = dependencies({ provider: null });
  const response = await createParticipantQuoteHandler(value)(request());
  assert.equal(response.status, 503);
  assert.equal((await response.json()).error, "TRUSTED_PONS_MARKET_PROVIDER_NOT_CONFIGURED");
  assert.equal(calls.db.value, 0);
  assert.equal(calls.issued.length, 0);
});

test("ignores caller-supplied market values and derives all quote terms from the provider", async () => {
  const { value, calls } = dependencies();
  const response = await createParticipantQuoteHandler(value)(request({
    queueEntryId, inputUsdGAtomic: "100",
    buybackAmountUsdGAtomic: "999999999",
    abcQuantityAtomic: "999999999",
    executionCostsUsdGAtomic: "0",
    marketEvidence: { source: "CLIENT" },
  }));
  assert.equal(response.status, 200);
  assert.equal(calls.issued.length, 1);
  assert.equal(calls.issued[0]!.buybackAmountUsdG, 105n);
  assert.equal(calls.issued[0]!.abcQuantityAtomic, 990n);
  assert.equal(calls.issued[0]!.executionCostsUsdG, 2n);
  assert.equal(calls.issued[0]!.purchaseCostUsdG, 100n);
  assert.equal(calls.issued[0]!.wallet, "0x00000000000000000000000000000000000000ab");
  assert.equal(calls.issued[0]!.analysisEvidence.source, "PONS_FAMILY");
  assert.equal(calls.issued[0]!.analysisEvidence.marketSellValueUsdGAtomic, "106");
  assert.equal(calls.issued[0]!.analysisEvidence.minimumMarketSellValueUsdGAtomic, "105");
  assert.equal(calls.issued[0]!.analysisEvidence.projectBuybackOfferUsdGAtomic, "105");
  const responseBody = await response.json() as Record<string, unknown>;
  assert.equal(responseBody.projectBuybackOfferUsdGAtomic, "105");
  assert.equal(responseBody.marketSellValueUsdGAtomic, "106");
  assert.equal(responseBody.targetReturnBps, "200");
});


test("rejects a market value that cannot cover the minimum participant return and execution costs", async () => {
  const belowRequired = { ...evidence, expectedUsdGReturnAtomic: 95n, minimumUsdGReturnAtomic: 90n };
  const { value, calls } = dependencies({
    provider: { readCycleEvidence: async () => belowRequired },
  });
  const response = await createParticipantQuoteHandler(value)(request());
  assert.equal(response.status, 409);
  const body = await response.json() as Record<string, unknown>;
  assert.equal(body.error, "MARKET_VALUE_BELOW_REQUIRED_BUYBACK");
  assert.equal(body.minimumMarketSellValueUsdGAtomic, "90");
  assert.equal(body.requiredMarketSellValueUsdGAtomic, "104");
  assert.equal(body.shortfallUsdGAtomic, "14");
  assert.equal(body.retryWhenMarketImproves, true);
  assert.equal(calls.issued.length, 0);
});

test("uses market sell value as a floor but rejects an offer above the 5 percent ceiling", async () => {
  const aboveTarget = { ...evidence, expectedUsdGReturnAtomic: 106n, minimumUsdGReturnAtomic: 105n };
  const { value, calls } = dependencies({
    provider: { readCycleEvidence: async () => aboveTarget },
  });
  const response = await createParticipantQuoteHandler(value)(request());
  assert.equal(response.status, 200);
  assert.equal(calls.issued[0]!.buybackAmountUsdG, 105n);
  assert.equal(calls.issued[0]!.buybackAmountUsdG - 100n - 2n, 3n);
  const aboveCeiling = { ...evidence, expectedUsdGReturnAtomic: 108n, minimumUsdGReturnAtomic: 108n };
  const blocked = dependencies({
    provider: { readCycleEvidence: async () => aboveCeiling },
    issueQuote: async (request) => {
      const netBps = (request.buybackAmountUsdG - request.purchaseCostUsdG - request.executionCostsUsdG) * 10_000n / request.purchaseCostUsdG;
      if (netBps > 500n) throw new Error("Net return exceeds policy");
      return makeQuote(request);
    },
  });
  const blockedResponse = await createParticipantQuoteHandler(blocked.value)(request());
  assert.equal(blockedResponse.status, 503);
  assert.equal(blocked.calls.issued.length, 0);
});

test("rejects provider evidence with wrong identity, stale timestamps, or unsafe minimum output", async () => {
  for (const altered of [
    { ...evidence, poolAddress: "0x0000000000000000000000000000000000000004" },
    { ...evidence, poolId: "0x" + "00".repeat(32) },
    { ...evidence, hookAddress: "0x0000000000000000000000000000000000000004" },
    { ...evidence, quoteAssetAddress: "0x0000000000000000000000000000000000000004" },
    { ...evidence, observedAtMs: 1 },
    { ...evidence, availableDepthUsdGAtomic: 0n },
    { ...evidence, minimumAbcOutputAtomic: 1_001n },
    { ...evidence, minimumUsdGReturnAtomic: 111n },
    { ...evidence, inputUsdGAtomic: 99n },
    { ...evidence, hookFeeConfiguration: { ...evidence.hookFeeConfiguration!, creatorFeeBps: 260 } },
    { ...evidence, executionCostEvidence: undefined },
  ]) {
    const { value, calls } = dependencies({
      provider: { readCycleEvidence: async () => altered },
    });
    const response = await createParticipantQuoteHandler(value)(request());
    assert.equal(response.status, 503);
    assert.equal(calls.issued.length, 0);
  }
});

test("fails closed when the quote issuer reports insufficient treasury reserve", async () => {
  const { value } = dependencies({
    issueQuote: async () => { throw new Error("Insufficient uncommitted USDG treasury reserve"); },
  });
  const response = await createParticipantQuoteHandler(value)(request());
  assert.equal(response.status, 409);
  assert.equal((await response.json()).error, "INSUFFICIENT_VERIFIED_TREASURY_RESERVE");
});

test("rejects non-positive or malformed USDG input before provider access", async () => {
  for (const amount of ["0", "-1", "1.2", "1e3", "9".repeat(79)]) {
    const { value, calls } = dependencies();
    const response = await createParticipantQuoteHandler(value)(request({ queueEntryId, inputUsdGAtomic: amount }));
    assert.equal(response.status, 400);
    assert.equal(calls.provider.value, 0);
    assert.equal(calls.issued.length, 0);
  }
});

test("rejects a request above the configured rolling USDG cap before provider access", async () => {
  const { value, calls } = dependencies();
  const response = await createParticipantQuoteHandler(value)(request({
    queueEntryId, inputUsdGAtomic: "10001",
  }));
  assert.equal(response.status, 409);
  assert.equal((await response.json()).error, "ROLLING_WALLET_LIMIT_EXCEEDED");
  assert.equal(calls.provider.value, 0);
  assert.equal(calls.issued.length, 0);
});

test("fails closed if an injected quote policy exceeds the absolute 100 USDG wallet cap", async () => {
  const { value, calls } = dependencies({
    policy: {
      ...policy,
      quote: { ...policy.quote, maxRolling24hUsdGAtomic: 100_000_001n },
    },
  });
  const response = await createParticipantQuoteHandler(value)(request());
  assert.equal(response.status, 503);
  assert.equal((await response.json()).error, "VERIFIED_USDG_LIMIT_OUTSIDE_APPROVED_100_USDG_CAP");
  assert.equal(calls.db.value, 0);
  assert.equal(calls.provider.value, 0);
  assert.equal(calls.issued.length, 0);
});
