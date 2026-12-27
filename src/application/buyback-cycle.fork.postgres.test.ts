import test from "node:test";
import assert from "node:assert/strict";
import { Pool } from "pg";
import { ABC_PONS_V4_MARKET as market } from "./abc-pons-v4-market.js";
import { createParticipantQuoteHandler, type QuoteMarketConfiguration } from "./participant-quote-api.js";
import { createPonsV4ReadOnlyProvider, type RpcTransport } from "./pons-v4-readonly-provider.js";
import { issuePersistentQuote } from "./quote-issuer.js";
import { evaluateOpportunity } from "../domain/profitability.js";

const pool = new Pool({
  host: process.env.PGHOST ?? "localhost",
  port: Number(process.env.PGPORT ?? 5432),
  user: process.env.PGUSER ?? "abc_test",
  password: process.env.PGPASSWORD ?? "abc_test",
  database: process.env.PGDATABASE ?? "abc_test",
  max: 2,
});
const forkUrl = process.env.ABC_FORK_RPC_URL ?? "";
const participant = "0x00000000000000000000000000000000000000ab";
const authUserId = "00000000-0000-4000-8000-000000000301";
const idempotencyKey = "00000000-0000-4000-8000-000000000302";
let rpcId = 0;
let broadcastCalls = 0;
const broadcastMethods = new Set([
  "eth_sendTransaction", "eth_sendRawTransaction", "personal_sendTransaction",
  "wallet_sendTransaction", "eth_signTransaction",
]);
const rpc: RpcTransport = async (method, params) => {
  if (broadcastMethods.has(method)) {
    broadcastCalls++;
    throw new Error("Broadcast methods are forbidden in the mainnet-fork test");
  }
  const response = await fetch(forkUrl, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: ++rpcId, method, params }),
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) throw new Error("Local Anvil RPC request failed");
  const payload = await response.json() as { result?: unknown; error?: { message?: string } };
  if (payload.error || payload.result === undefined) throw new Error(payload.error?.message ?? "Local Anvil RPC returned no result");
  return payload.result;
};

test("pinned Robinhood mainnet fork: live quote, net-profit and treasury reserve gates run without broadcasting", {
  skip: !forkUrl,
}, async () => {
  const provider = createPonsV4ReadOnlyProvider(rpc);
  const configuration: QuoteMarketConfiguration = {
    chainId: market.chainId,
    protocolVersion: "UNISWAP_V4_PONS_HOOK",
    poolType: "UNISWAP_V4_SINGLETON",
    tokenAddress: market.tokenAddress,
    poolAddress: market.poolManagerAddress,
    poolId: market.poolId,
    hookAddress: market.hookAddress,
    quoteAssetAddress: market.quoteAssetAddress,
    tokenDecimals: market.expectedTokenDecimals,
    quoteAssetDecimals: market.expectedQuoteDecimals,
  };
  const inputUsdGAtomic = 1_000_000n;
  const evidence = await provider.readCycleEvidence(configuration, inputUsdGAtomic, participant);

  // The fork is a pinned historical state snapshot. Use its block timestamp as
  // the simulated quote clock; production wall-clock freshness is covered by
  // participant-quote-api tests and the separate live-RPC verification step.
  const simulationNow = evidence.observedAtMs + 1_000;
  assert.equal(evidence.chainId, 4663);
  assert.equal(evidence.poolId, market.poolId);
  assert.equal(evidence.poolIdentityVerified, true);
  assert.equal(evidence.hookFeeConfiguration?.creatorFeeBps, 270);
  assert.equal(evidence.hookFeeConfiguration?.protocolFeeBps, 30);
  assert.equal(evidence.hookFeeConfiguration?.buybackEnabled, false);
  assert.ok(evidence.expectedAbcOutputAtomic > 0n);
  assert.ok(evidence.minimumAbcOutputAtomic > 0n);
  assert.ok(evidence.minimumAbcOutputAtomic <= evidence.expectedAbcOutputAtomic);
  assert.ok(evidence.expectedUsdGReturnAtomic > 0n);
  assert.ok(evidence.minimumUsdGReturnAtomic > 0n);
  assert.ok(evidence.minimumUsdGReturnAtomic <= evidence.expectedUsdGReturnAtomic);
  assert.ok(evidence.availableDepthUsdGAtomic >= inputUsdGAtomic * 2n);
  assert.ok(evidence.executionCostsUsdGAtomic > 0n);
  assert.ok(evidence.expiresAtMs > simulationNow, "fork quote evidence must be valid at its simulated block time");
  const ttlMs = Math.min(20_000, evidence.expiresAtMs - simulationNow);
  assert.ok(ttlMs > 0);

  const targetPremium = (inputUsdGAtomic * 10_200n + 9_999n) / 10_000n;
  const targetWithCosts = targetPremium + evidence.executionCostsUsdGAtomic;
  const buybackAmount = targetWithCosts > evidence.minimumUsdGReturnAtomic
    ? targetWithCosts : evidence.minimumUsdGReturnAtomic;
  const profitability = evaluateOpportunity({
    purchaseCostUsdG: inputUsdGAtomic,
    buybackProceedsUsdG: buybackAmount,
    executionCostsUsdG: evidence.executionCostsUsdGAtomic,
    quoteExpiresAt: simulationNow + ttlMs,
  }, simulationNow, 200n, 500n);
  assert.equal(profitability.eligible, true, profitability.reason);
  assert.ok(profitability.netReturnUsdG >= inputUsdGAtomic * 200n / 10_000n,
    "hook fees, slippage and execution costs must be included before the net-return gate");

  await pool.query(`TRUNCATE abc_private.settlements, abc_private.settlement_intents,
    abc_private.treasury_ledger, abc_private.creator_fee_claim_receipts,
    abc_private.quote_reservations, abc_private.quotes,
    abc_private.creator_fee_receipts, abc_private.queue_entries,
    abc_private.traders RESTART IDENTITY CASCADE`);
  await pool.query(
    `UPDATE abc_private.treasury_state
        SET creator_fees_received_usdg = 0, buyback_available_usdg = 0,
            buyback_committed_usdg = 0, buyback_spent_usdg = 0,
            operations_retained_usdg = 0
      WHERE singleton = true`,
  );
  const trader = await pool.query<{ id: string }>(
    "INSERT INTO abc_private.traders(wallet_address,auth_user_id) VALUES ($1,$2) RETURNING id",
    [participant, authUserId],
  );
  const queue = await pool.query<{ id: string }>(
    `INSERT INTO abc_private.queue_entries
       (trader_id, status, waiting_period_ms, waiting_started_at, idempotency_key)
     VALUES ($1, 'ANALYSIS', 3600000, clock_timestamp() - interval '2 hours', 'fork-buyback-cycle')
     RETURNING id`,
    [trader.rows[0]!.id],
  );

  const quotePolicy = {
    maxRolling24hUsdGAtomic: 100_000_000n,
    minimumNetReturnBps: 200n,
    maximumNetReturnBps: 500n,
    maximumQuoteTtlMs: 20_000,
  };
  const quoteHandler = createParticipantQuoteHandler({
    pool,
    verifyAccessToken: async token => token === "fork-test-session" ? { id: authUserId } : null,
    provider: {
      readCycleEvidence: async (config, input, wallet) => {
        assert.equal(config.poolId, market.poolId);
        assert.equal(input, inputUsdGAtomic);
        assert.equal(wallet.toLowerCase(), participant);
        return evidence;
      },
    },
    configuration,
    policy: {
      quote: quotePolicy,
      maximumEvidenceAgeMs: 5_000,
      maximumPriceImpactBps: 300n,
      minimumDepthMultipleBps: 20_000n,
    },
    issueQuote: (request, policy) => issuePersistentQuote(pool, request, policy),
    now: () => simulationNow,
  });
  const makeRequest = () => new Request("https://abc.test/api/participant/quote", {
    method: "POST",
    headers: {
      authorization: "Bearer fork-test-session",
      "content-type": "application/json",
      "idempotency-key": idempotencyKey,
    },
    body: JSON.stringify({ queueEntryId: queue.rows[0]!.id, inputUsdGAtomic: inputUsdGAtomic.toString() }),
  });

  assert.ok(evidence.treasuryBalanceUsdGAtomic >= buybackAmount,
    "forked central wallet must hold enough USDG to isolate the ledger-reserve guard");
  const shortReserve = buybackAmount - 1n;
  await pool.query(
    `UPDATE abc_private.treasury_state
        SET creator_fees_received_usdg = $1, buyback_available_usdg = $1
      WHERE singleton = true`,
    [shortReserve.toString()],
  );
  const blockedResponse = await quoteHandler(makeRequest());
  assert.equal(blockedResponse.status, 409);
  assert.equal((await blockedResponse.json() as { error: string }).error, "INSUFFICIENT_VERIFIED_TREASURY_RESERVE");
  const blocked = await pool.query<{
    quotes: string; reservations: string; available: string; committed: string;
  }>(`SELECT
      (SELECT count(*) FROM abc_private.quotes)::text AS quotes,
      (SELECT count(*) FROM abc_private.quote_reservations)::text AS reservations,
      buyback_available_usdg::text AS available,
      buyback_committed_usdg::text AS committed
    FROM abc_private.treasury_state WHERE singleton = true`);
  assert.deepEqual(blocked.rows[0], {
    quotes: "0", reservations: "0", available: shortReserve.toString(), committed: "0",
  }, "insufficient verified ledger reserve must roll back the entire quote transaction");

  await pool.query(
    `UPDATE abc_private.treasury_state
        SET creator_fees_received_usdg = $1, buyback_available_usdg = $1
      WHERE singleton = true`,
    [buybackAmount.toString()],
  );
  const issuedResponse = await quoteHandler(makeRequest());
  assert.equal(issuedResponse.status, 200);
  const issuedBody = await issuedResponse.json() as {
    status: string; projectBuybackOfferUsdGAtomic: string;
    quote: { id: string; buybackAmountUsdGAtomic: string };
  };
  assert.equal(issuedBody.status, "ISSUED");
  assert.equal(issuedBody.projectBuybackOfferUsdGAtomic, buybackAmount.toString());
  assert.equal(issuedBody.quote.buybackAmountUsdGAtomic, buybackAmount.toString());

  const committed = await pool.query<{
    available: string; committed: string; active_reservations: string;
  }>(`SELECT buyback_available_usdg::text AS available,
             buyback_committed_usdg::text AS committed,
             (SELECT count(*) FROM abc_private.quote_reservations WHERE status = 'ACTIVE')::text AS active_reservations
       FROM abc_private.treasury_state WHERE singleton = true`);
  assert.deepEqual(committed.rows[0], {
    available: "0", committed: buybackAmount.toString(), active_reservations: "1",
  });
  assert.equal(broadcastCalls, 0, "quote and reserve lifecycle must never broadcast a swap or transfer");
});

test.after(async () => {
  await pool.end();
});
