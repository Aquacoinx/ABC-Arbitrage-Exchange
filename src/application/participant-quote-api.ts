import { randomUUID } from "node:crypto";
import type { AccessTokenVerifier } from "./participant-api.js";
import type { SqlPool, PersistentQuote, PersistentQuotePolicy, PersistentQuoteRequest } from "./quote-issuer.js";

export interface QuoteMarketConfiguration {
  chainId: number;
  protocolVersion: string;
  poolType: string;
  tokenAddress: string;
  poolAddress: string;
  poolId: string;
  hookAddress: string;
  quoteAssetAddress: string;
  tokenDecimals: number;
  quoteAssetDecimals: number;
}

export interface TrustedCycleQuoteEvidence {
  source: "PONS_FAMILY";
  chainId: number;
  protocolVersion: string;
  poolType: string;
  tokenAddress: string;
  poolAddress: string;
  poolId: string;
  hookAddress: string;
  quoteAssetAddress: string;
  tokenDecimals: number;
  quoteAssetDecimals: number;
  inputUsdGAtomic: bigint;
  expectedAbcOutputAtomic: bigint;
  minimumAbcOutputAtomic: bigint;
  expectedUsdGReturnAtomic: bigint;
  minimumUsdGReturnAtomic: bigint;
  executionCostsUsdGAtomic: bigint;
  priceImpactBps: bigint;
  availableDepthUsdGAtomic: bigint;
  treasuryBalanceUsdGAtomic?: bigint;
  observedAtMs: number;
  expiresAtMs: number;
  poolIdentityVerified: boolean;
  hookFeeConfiguration?: {
    creatorTaxBps: number;
    protocolFeeShareBps: number;
    hookFeeBps: number;
    creatorFeeBps: number;
    protocolFeeBps: number;
    buybackBurnBps: number;
    maxInternalPriceImpactBps: number;
    buybackEnabled: boolean;
    buybackVestingSeconds: bigint;
  };
  executionCostEvidence?: Record<string, string>;
}

export interface TrustedCycleQuoteProvider {
  /** Server-side provider adapter only. Never populate this from HTTP request data. */
  readCycleEvidence(
    configuration: Readonly<QuoteMarketConfiguration>,
    inputUsdGAtomic: bigint,
    participantWallet: string,
    abcQuantityAtomic?: bigint,
  ): Promise<TrustedCycleQuoteEvidence>;
}

export interface QuoteApiPolicy {
  quote: PersistentQuotePolicy;
  maximumEvidenceAgeMs: number;
  maximumPriceImpactBps: bigint;
  minimumDepthMultipleBps: bigint;
}

export interface QuoteIssuer {
  (request: PersistentQuoteRequest, policy: PersistentQuotePolicy): Promise<PersistentQuote>;
}

export interface QuoteApiDependencies {
  pool: SqlPool;
  verifyAccessToken: AccessTokenVerifier;
  provider: TrustedCycleQuoteProvider | null;
  configuration: QuoteMarketConfiguration | null;
  policy: QuoteApiPolicy | null;
  issueQuote: QuoteIssuer;
  now?: () => number;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const ADDRESS = /^0x[0-9a-fA-F]{40}$/;

function json(status: number, body: Record<string, unknown>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "private, no-store",
      vary: "authorization",
    },
  });
}

function validConfiguration(configuration: QuoteMarketConfiguration | null): configuration is QuoteMarketConfiguration {
  return !!configuration &&
    Number.isSafeInteger(configuration.chainId) && configuration.chainId > 0 &&
    !!configuration.protocolVersion.trim() && !!configuration.poolType.trim() &&
    ADDRESS.test(configuration.tokenAddress) &&
    ADDRESS.test(configuration.poolAddress) &&
    /^0x[0-9a-fA-F]{64}$/.test(configuration.poolId) &&
    ADDRESS.test(configuration.hookAddress) &&
    ADDRESS.test(configuration.quoteAssetAddress) &&
    Number.isInteger(configuration.tokenDecimals) && configuration.tokenDecimals >= 0 && configuration.tokenDecimals <= 255 &&
    Number.isInteger(configuration.quoteAssetDecimals) && configuration.quoteAssetDecimals >= 0 && configuration.quoteAssetDecimals <= 255;
}

function evidenceMatches(
  evidence: TrustedCycleQuoteEvidence,
  configuration: QuoteMarketConfiguration,
  inputUsdGAtomic: bigint,
  policy: QuoteApiPolicy,
  now: number,
): boolean {
  return evidence.source === "PONS_FAMILY" &&
    evidence.chainId === configuration.chainId &&
    evidence.protocolVersion === configuration.protocolVersion &&
    evidence.poolType === configuration.poolType &&
    evidence.tokenAddress.toLowerCase() === configuration.tokenAddress.toLowerCase() &&
    evidence.poolAddress.toLowerCase() === configuration.poolAddress.toLowerCase() &&
    evidence.poolId.toLowerCase() === configuration.poolId.toLowerCase() &&
    evidence.hookAddress.toLowerCase() === configuration.hookAddress.toLowerCase() &&
    evidence.quoteAssetAddress.toLowerCase() === configuration.quoteAssetAddress.toLowerCase() &&
    evidence.tokenDecimals === configuration.tokenDecimals &&
    evidence.quoteAssetDecimals === configuration.quoteAssetDecimals &&
    evidence.poolIdentityVerified === true &&
    !!evidence.hookFeeConfiguration &&
    evidence.hookFeeConfiguration.creatorTaxBps === 200 &&
    evidence.hookFeeConfiguration.protocolFeeShareBps === 3000 &&
    evidence.hookFeeConfiguration.hookFeeBps === 100 &&
    evidence.hookFeeConfiguration.creatorFeeBps === 270 &&
    evidence.hookFeeConfiguration.protocolFeeBps === 30 &&
    evidence.hookFeeConfiguration.buybackBurnBps === 5000 &&
    evidence.hookFeeConfiguration.maxInternalPriceImpactBps === 300 &&
    evidence.hookFeeConfiguration.buybackEnabled === false &&
    !!evidence.executionCostEvidence &&
    BigInt(evidence.executionCostEvidence.gasUnits ?? "0") > 0n &&
    BigInt(evidence.executionCostEvidence.gasPriceWei ?? "0") > 0n &&
    BigInt(evidence.executionCostEvidence.ethUsdAnswer ?? "0") > 0n &&
    BigInt(evidence.executionCostEvidence.usdgUsdAnswer ?? "0") > 0n &&
    evidence.executionCostEvidence.safetyMultiplier === "2" &&
    evidence.inputUsdGAtomic === inputUsdGAtomic &&
    evidence.expectedAbcOutputAtomic > 0n &&
    evidence.minimumAbcOutputAtomic > 0n &&
    evidence.minimumAbcOutputAtomic <= evidence.expectedAbcOutputAtomic &&
    evidence.expectedUsdGReturnAtomic > 0n &&
    evidence.minimumUsdGReturnAtomic > 0n &&
    evidence.minimumUsdGReturnAtomic <= evidence.expectedUsdGReturnAtomic &&
    evidence.executionCostsUsdGAtomic > 0n &&
    evidence.priceImpactBps >= 0n &&
    evidence.priceImpactBps <= BigInt(evidence.hookFeeConfiguration.maxInternalPriceImpactBps) &&
    evidence.priceImpactBps <= policy.maximumPriceImpactBps &&
    evidence.availableDepthUsdGAtomic * 10_000n >= inputUsdGAtomic * policy.minimumDepthMultipleBps &&
    Number.isSafeInteger(evidence.observedAtMs) &&
    evidence.observedAtMs <= now &&
    now - evidence.observedAtMs <= policy.maximumEvidenceAgeMs &&
    Number.isSafeInteger(evidence.expiresAtMs) &&
    evidence.expiresAtMs > now;
}

/**
 * Authenticated participant quote boundary. The request supplies only its
 * queue identity and requested USDG size. All market prices, outputs, costs
 * and evidence come from the server-injected provider adapter.
 */
export function createParticipantQuoteHandler(dependencies: QuoteApiDependencies) {
  return async (request: Request): Promise<Response> => {
    if (request.method !== "POST") return json(405, { error: "METHOD_NOT_ALLOWED" });
    const bearer = /^Bearer ([^\s]+)$/i.exec(request.headers.get("authorization") ?? "");
    if (!bearer) return json(401, { error: "AUTHENTICATION_REQUIRED" });
    const identity = await dependencies.verifyAccessToken(bearer[1]!);
    if (!identity) return json(401, { error: "INVALID_SESSION" });

    const idempotencyKey = request.headers.get("idempotency-key")?.trim() ?? "";
    if (!UUID.test(idempotencyKey)) return json(400, { error: "VALID_UUID_IDEMPOTENCY_KEY_REQUIRED" });

    let body: unknown;
    try { body = await request.json(); } catch { return json(400, { error: "INVALID_JSON" }); }
    if (!body || typeof body !== "object" || Array.isArray(body)) return json(400, { error: "INVALID_REQUEST" });
    const input = body as Record<string, unknown>;
    if (typeof input.queueEntryId !== "string" || !UUID.test(input.queueEntryId) ||
        typeof input.inputUsdGAtomic !== "string" || input.inputUsdGAtomic.length > 78 || !/^[1-9][0-9]*$/.test(input.inputUsdGAtomic)) {
      return json(400, { error: "QUEUE_ENTRY_AND_POSITIVE_USDG_AMOUNT_REQUIRED" });
    }
    const inputUsdGAtomic = BigInt(input.inputUsdGAtomic);

    if (!dependencies.provider) return json(503, { error: "TRUSTED_PONS_MARKET_PROVIDER_NOT_CONFIGURED" });
    if (!validConfiguration(dependencies.configuration) || !dependencies.policy ||
        !Number.isSafeInteger(dependencies.policy.maximumEvidenceAgeMs) ||
        dependencies.policy.maximumEvidenceAgeMs <= 0 ||
        dependencies.policy.maximumPriceImpactBps < 0n ||
        dependencies.policy.minimumDepthMultipleBps <= 0n) {
      return json(503, { error: "VERIFIED_MARKET_CONFIGURATION_OR_POLICY_MISSING" });
    }
    if (dependencies.policy.quote.minimumNetReturnBps < 200n ||
        dependencies.policy.quote.maximumNetReturnBps < dependencies.policy.quote.minimumNetReturnBps ||
        dependencies.policy.quote.maximumNetReturnBps > 500n) {
      return json(503, { error: "QUOTE_RETURN_POLICY_OUTSIDE_APPROVED_2_TO_5_PERCENT_RANGE" });
    }
    if (dependencies.policy.quote.minimumNetReturnBps < 200n ||
        dependencies.policy.quote.maximumNetReturnBps < dependencies.policy.quote.minimumNetReturnBps ||
        dependencies.policy.quote.maximumNetReturnBps > 500n) {
      return json(503, { error: "QUOTE_RETURN_POLICY_OUTSIDE_APPROVED_2_TO_5_PERCENT_RANGE" });
    }
    if (typeof dependencies.policy.quote.maxRolling24hUsdGAtomic !== "bigint" ||
        dependencies.policy.quote.maxRolling24hUsdGAtomic <= 0n ||
        dependencies.policy.quote.maxRolling24hUsdGAtomic > 100_000_000n) {
      return json(503, { error: "VERIFIED_USDG_LIMIT_OUTSIDE_APPROVED_100_USDG_CAP" });
    }
    // Reject an individually oversized request before invoking the external
    // provider. The quote issuer still enforces the rolling aggregate under
    // the trader lock inside its database transaction.
    if (inputUsdGAtomic > dependencies.policy.quote.maxRolling24hUsdGAtomic) {
      return json(409, { error: "ROLLING_WALLET_LIMIT_EXCEEDED" });
    }

    let wallet: string | undefined;
    let client: Awaited<ReturnType<SqlPool["connect"]>> | undefined;
    try {
      client = await dependencies.pool.connect();
      const owned = await client.query<{ wallet_address: string }>(
        `SELECT t.wallet_address
           FROM abc_private.traders t
           JOIN abc_private.queue_entries q ON q.trader_id = t.id
          WHERE t.auth_user_id = $1 AND t.status = 'ACTIVE'
            AND q.id = $2 AND q.status = 'ANALYSIS'
          LIMIT 1`,
        [identity.id, input.queueEntryId],
      );
      wallet = owned.rows[0]?.wallet_address;
    } catch {
      return json(503, { error: "PARTICIPANT_QUOTE_LOOKUP_UNAVAILABLE" });
    } finally {
      client?.release();
    }
    if (!wallet) return json(409, { error: "OWNED_ANALYSIS_QUEUE_ENTRY_REQUIRED" });

    const now = (dependencies.now ?? Date.now)();
    if (!Number.isSafeInteger(now) || now < 0) return json(503, { error: "QUOTE_VALIDATION_CLOCK_UNAVAILABLE" });
    let evidence: TrustedCycleQuoteEvidence;
    try {
      evidence = await dependencies.provider.readCycleEvidence(dependencies.configuration, inputUsdGAtomic, wallet);
    } catch {
      return json(503, { error: "TRUSTED_MARKET_EVIDENCE_UNAVAILABLE" });
    }
    let acceptedEvidence = false;
    try {
      acceptedEvidence = evidenceMatches(evidence, dependencies.configuration, inputUsdGAtomic, dependencies.policy, now);
    } catch {
      acceptedEvidence = false;
    }
    if (!acceptedEvidence) return json(503, { error: "MARKET_EVIDENCE_FAILED_VALIDATION" });

    const ttlMs = Math.min(
      dependencies.policy.quote.maximumQuoteTtlMs,
      evidence.expiresAtMs - now,
    );
    if (!Number.isSafeInteger(ttlMs) || ttlMs <= 0) return json(503, { error: "MARKET_QUOTE_EXPIRED" });

    const analysisEvidence: Record<string, unknown> = {
      source: evidence.source,
      chainId: evidence.chainId,
      protocolVersion: evidence.protocolVersion,
      poolType: evidence.poolType,
      tokenAddress: evidence.tokenAddress.toLowerCase(),
      poolAddress: evidence.poolAddress.toLowerCase(),
      poolId: evidence.poolId.toLowerCase(),
      hookAddress: evidence.hookAddress.toLowerCase(),
      quoteAssetAddress: evidence.quoteAssetAddress.toLowerCase(),
      tokenDecimals: evidence.tokenDecimals,
      quoteAssetDecimals: evidence.quoteAssetDecimals,
      inputUsdGAtomic: evidence.inputUsdGAtomic.toString(),
      expectedAbcOutputAtomic: evidence.expectedAbcOutputAtomic.toString(),
      minimumAbcOutputAtomic: evidence.minimumAbcOutputAtomic.toString(),
      expectedUsdGReturnAtomic: evidence.expectedUsdGReturnAtomic.toString(),
      minimumUsdGReturnAtomic: evidence.minimumUsdGReturnAtomic.toString(),
      marketSellValueUsdGAtomic: evidence.expectedUsdGReturnAtomic.toString(),
      minimumMarketSellValueUsdGAtomic: evidence.minimumUsdGReturnAtomic.toString(),
      hookFeeConfiguration: evidence.hookFeeConfiguration ? {
        ...evidence.hookFeeConfiguration,
        buybackVestingSeconds: evidence.hookFeeConfiguration.buybackVestingSeconds.toString(),
      } : null,
      executionCostEvidence: evidence.executionCostEvidence ?? null,
      executionCostsUsdGAtomic: evidence.executionCostsUsdGAtomic.toString(),
      priceImpactBps: evidence.priceImpactBps.toString(),
      availableDepthUsdGAtomic: evidence.availableDepthUsdGAtomic.toString(),
      ...(evidence.treasuryBalanceUsdGAtomic === undefined ? {} : {
        treasuryBalanceUsdGAtomic: evidence.treasuryBalanceUsdGAtomic.toString(),
      }),
      observedAtMs: evidence.observedAtMs,
      expiresAtMs: evidence.expiresAtMs,
      poolIdentityVerified: evidence.poolIdentityVerified,
    };

    const targetReturnBps = dependencies.policy.quote.minimumNetReturnBps;
    const targetPremium = (inputUsdGAtomic * (10_000n + targetReturnBps) + 9_999n) / 10_000n;
    const targetBuybackAmount = targetPremium + evidence.executionCostsUsdGAtomic;

    // The participant payout must be supported by the conservative, minimum
    // market sellback value. Never manufacture a profitable-looking offer by
    // setting a payout above what the verified market evidence can support.
    if (evidence.minimumUsdGReturnAtomic < targetBuybackAmount) {
      return json(409, {
        error: "MARKET_VALUE_BELOW_REQUIRED_BUYBACK",
        minimumMarketSellValueUsdGAtomic: evidence.minimumUsdGReturnAtomic.toString(),
        requiredMarketSellValueUsdGAtomic: targetBuybackAmount.toString(),
        shortfallUsdGAtomic: (targetBuybackAmount - evidence.minimumUsdGReturnAtomic).toString(),
        retryWhenMarketImproves: true,
      });
    }

    const buybackAmountUsdGAtomic = evidence.minimumUsdGReturnAtomic;

    analysisEvidence.projectBuybackOfferUsdGAtomic = buybackAmountUsdGAtomic.toString();
    analysisEvidence.targetReturnBps = targetReturnBps.toString();

    try {
      const quote = await dependencies.issueQuote({
        id: idempotencyKey,
        wallet,
        queueEntryId: input.queueEntryId,
        purchaseCostUsdG: inputUsdGAtomic,
        buybackAmountUsdG: buybackAmountUsdGAtomic,
        abcQuantityAtomic: evidence.minimumAbcOutputAtomic,
        executionCostsUsdG: evidence.executionCostsUsdGAtomic,
        ttlMs,
        analysisEvidence,
      }, dependencies.policy.quote);
      return json(200, {
        quote: {
          id: quote.id,
          purchaseCostUsdGAtomic: quote.purchaseCostUsdG.toString(),
          buybackAmountUsdGAtomic: quote.buybackAmountUsdG.toString(),
          abcQuantityAtomic: quote.abcQuantityAtomic.toString(),
          netReturnUsdGAtomic: quote.netReturnUsdG.toString(),
          netReturnBps: quote.netReturnBps.toString(),
          issuedAt: quote.issuedAt.toISOString(),
          expiresAt: quote.expiresAt.toISOString(),
        },
        status: "ISSUED",
        marketSellValueUsdGAtomic: evidence.expectedUsdGReturnAtomic.toString(),
        minimumMarketSellValueUsdGAtomic: evidence.minimumUsdGReturnAtomic.toString(),
        projectBuybackOfferUsdGAtomic: buybackAmountUsdGAtomic.toString(),
        targetReturnBps: targetReturnBps.toString(),
        executionCostsUsdGAtomic: evidence.executionCostsUsdGAtomic.toString(),
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : "";
      if (/Insufficient uncommitted USDG treasury reserve|On-chain USDG balance|Verified on-chain treasury balance/.test(message)) {
        return json(409, { error: "INSUFFICIENT_VERIFIED_TREASURY_RESERVE" });
      }
      if (/Rolling 24-hour USDG wallet limit exceeded/.test(message)) {
        return json(409, { error: "ROLLING_WALLET_LIMIT_EXCEEDED" });
      }
      if (/not ready for quote issuance|waiting period/.test(message)) {
        return json(409, { error: "QUEUE_ENTRY_NOT_ELIGIBLE" });
      }
      return json(503, { error: "QUOTE_ISSUANCE_BLOCKED" });
    }
  };
}

export function createQuoteIdempotencyKey(): string {
  return randomUUID();
}
