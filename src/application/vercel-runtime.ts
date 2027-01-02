import { Pool } from "pg";
import { checkParticipantCountry } from "./participant-country-gate.js";
import { createParticipantConsentHandler, hasCurrentParticipantConsent } from "./participant-consent-api.js";
import { SUPABASE_ROOT_CA_PEM } from "./supabase-root-ca.js";
import type { IncomingMessage, ServerResponse } from "node:http";
import { createParticipantStatusHandler, createSupabaseAccessTokenVerifier } from "./participant-api.js";
import { createParticipantQuoteHandler, type QuoteApiPolicy } from "./participant-quote-api.js";
import { createParticipantCycleHandler } from "./participant-cycle-api.js";
import { createAdminCycleControlsHandler } from "./admin-cycle-controls-api.js";
import { createLeaderboardHandler } from "./leaderboard-api.js";
import { issuePersistentQuote } from "./quote-issuer.js";
import { ABC_PONS_V4_MARKET } from "./abc-pons-v4-market.js";
import { createPonsV4ReadOnlyProvider, createRobinhoodRpcTransport } from "./pons-v4-readonly-provider.js";
import { createSettlementVerifier } from "./settlement-verifier.js";
import { createCreatorFeeReconciliationHandler } from "./creator-fee-reconciliation.js";
import { createParticipantReferralHandler } from "./referral-api.js";
import { createReferralAccrualRetryHandler } from "./referral-retry-api.js";
import { createTreasuryMaintenanceHandler } from "./treasury-maintenance-api.js";
import { createPrivateKeyDigestSigner } from "./private-key-digest-signer.js";
import { verifyAbcReturnWalletSigner } from "./abc-return-wallet-signer-preflight.js";
import { createTransactionSigner } from "./transaction-signer.js";
import { processDueAbcTreasuryTransfers } from "./abc-treasury-transfer-worker.js";
import {
  createParticipantRegistrationHandler,
  createSupabaseParticipantIdentityVerifier,
} from "./participant-registration-api.js";

let pool: Pool | undefined;
let registration: ReturnType<typeof createParticipantRegistrationHandler> | undefined;
let consent: ReturnType<typeof createParticipantConsentHandler> | undefined;
let status: ReturnType<typeof createParticipantStatusHandler> | undefined;
let referrals: ReturnType<typeof createParticipantReferralHandler> | undefined;
let quote: ReturnType<typeof createParticipantQuoteHandler> | undefined;
let cycle: ReturnType<typeof createParticipantCycleHandler> | undefined;
let creatorFees: ReturnType<typeof createCreatorFeeReconciliationHandler> | undefined;
let referralRetry: ReturnType<typeof createReferralAccrualRetryHandler> | undefined;
let leaderboard: ReturnType<typeof createLeaderboardHandler> | undefined;
let treasuryMaintenance: ReturnType<typeof createTreasuryMaintenanceHandler> | undefined;
let adminCycleControls: ReturnType<typeof createAdminCycleControlsHandler> | undefined;
let activeDatabaseHost = "NOT_INITIALIZED";
let activeConnectionVariable = "NONE";

function requiredAtomicEnvironment(name: string): bigint {
  const value = process.env[name] ?? "";
  if (!/^[1-9][0-9]*$/.test(value)) throw new Error(name + " must be configured as a positive integer");
  return BigInt(value);
}

/** ABC-native participant transfers. Reconciliation remains active while new transfers are disabled. */
async function runAutomatedParticipantPayouts(pool: Pool, rpc: ReturnType<typeof createRobinhoodRpcTransport>) {
  const enabled = process.env.ABC_PARTICIPANT_ABC_TRANSFERS_ENABLED === "true" &&
    process.env.ABC_EXECUTION_ENABLED === "true" &&
    process.env.ABC_SIGNING_ENABLED === "true" &&
    process.env.ABC_BROADCASTING_ENABLED === "true" &&
    process.env.ABC_EMERGENCY_PAUSED === "false";
  let signer: ReturnType<typeof createTransactionSigner> | undefined;
  let maxGasLimit: bigint | undefined;
  let maxFeePerGasWei: bigint | undefined;
  let maxPriorityFeePerGasWei: bigint | undefined;
  if (enabled) {
    const privateKey = process.env.ABC_MARKET_BUYBACK_PRIVATE_KEY || "";
    if (!/^0x[0-9a-f]{64}$/i.test(privateKey)) throw new Error("ABC_MARKET_BUYBACK_PRIVATE_KEY must be configured in the production secret store");
    const digestSigner = createPrivateKeyDigestSigner({
      privateKey, expectedAddress: ABC_PONS_V4_MARKET.marketBuybackWallet as `0x${string}`,
    });
    signer = createTransactionSigner({ digestSigner });
    maxGasLimit = requiredAtomicEnvironment("ABC_PARTICIPANT_TRANSFER_MAX_GAS_LIMIT");
    maxFeePerGasWei = requiredAtomicEnvironment("ABC_PARTICIPANT_TRANSFER_MAX_FEE_PER_GAS_WEI");
    maxPriorityFeePerGasWei = requiredAtomicEnvironment("ABC_PARTICIPANT_TRANSFER_MAX_PRIORITY_FEE_PER_GAS_WEI");
    if (maxGasLimit > 150_000n || maxFeePerGasWei > 100_000_000_000n ||
        maxPriorityFeePerGasWei > 10_000_000_000n || maxPriorityFeePerGasWei > maxFeePerGasWei) {
      throw new Error("ABC participant transfer gas caps exceed the configured safety ceiling");
    }
  }
  let refundSigner: ReturnType<typeof createTransactionSigner> | undefined;
  const refundPrivateKey = process.env.ABC_CENTRAL_TREASURY_PRIVATE_KEY || "";
  if (enabled && /^0x[0-9a-f]{64}$/i.test(refundPrivateKey)) {
    refundSigner = createTransactionSigner({ digestSigner: createPrivateKeyDigestSigner({
      privateKey: refundPrivateKey, expectedAddress: ABC_PONS_V4_MARKET.centralWallet as `0x${string}`,
    }) });
  }
  const result = await processDueAbcTreasuryTransfers({
    pool, rpc, sourceWallet: ABC_PONS_V4_MARKET.marketBuybackWallet,
    refundSourceWallet: ABC_PONS_V4_MARKET.centralWallet,
    ...(signer ? { signer } : {}), ...(refundSigner ? { refundSigner } : {}), enabled,
    ...(maxGasLimit !== undefined ? { maxGasLimit } : {}),
    ...(maxFeePerGasWei !== undefined ? { maxFeePerGasWei } : {}),
    ...(maxPriorityFeePerGasWei !== undefined ? { maxPriorityFeePerGasWei } : {}),
    limit: 10,
  });
  return { status: enabled ? "AUTOMATED" : "DISABLED", execution: result };
}



export function productionGateEnabled(
  flag: "ABC_QUOTE_POLICY_ENABLED" | "ABC_PARTICIPANT_PURCHASE_ENABLED" | "ABC_PARTICIPANT_RETURN_ENABLED",
  environment: NodeJS.ProcessEnv = process.env,
): boolean {
  // The emergency pause is a global deny switch. A feature flag alone must
  // never reopen a participant path while the programme is paused.
  return environment.ABC_EMERGENCY_PAUSED === "false" && environment[flag] === "true";
}

function buildQuoteApiPolicyFromEnvironment(): QuoteApiPolicy | null {
  // Keep the legacy participant quote endpoint aligned with the same explicit
  // production quote gate as the cycle API; do not depend on an orphaned flag.
  if (!productionGateEnabled("ABC_QUOTE_POLICY_ENABLED")) return null;
  const maxRolling = process.env.ABC_MAX_ROLLING_24H_USDG_ATOMIC ?? "";
  const minimumReturn = process.env.ABC_MIN_NET_RETURN_BPS ?? "";
  const maximumReturn = process.env.ABC_MAX_NET_RETURN_BPS ?? "";
  const maximumTtl = process.env.ABC_MAX_QUOTE_TTL_MS ?? "";
  const maximumEvidenceAge = process.env.ABC_MAX_EVIDENCE_AGE_MS ?? "";
  const maximumImpact = process.env.ABC_MAX_PRICE_IMPACT_BPS ?? "";
  const minimumDepth = process.env.ABC_MIN_DEPTH_MULTIPLE_BPS ?? "";
  if (![maxRolling, minimumReturn, maximumReturn, maximumTtl, maximumEvidenceAge, maximumImpact, minimumDepth]
    .every((value) => /^\d+$/.test(value))) return null;
  try {
    const quote = {
      maxRolling24hUsdGAtomic: BigInt(maxRolling),
      minimumNetReturnBps: BigInt(minimumReturn),
      maximumNetReturnBps: BigInt(maximumReturn),
      maximumQuoteTtlMs: Number(maximumTtl),
    };
    const maximumEvidenceAgeMs = Number(maximumEvidenceAge);
    const maximumPriceImpactBps = BigInt(maximumImpact);
    const minimumDepthMultipleBps = BigInt(minimumDepth);
    if (quote.maxRolling24hUsdGAtomic <= 0n || quote.maxRolling24hUsdGAtomic > 100_000_000n ||
        quote.minimumNetReturnBps < 200n || quote.maximumNetReturnBps > 500n ||
        quote.maximumNetReturnBps < quote.minimumNetReturnBps ||
        !Number.isSafeInteger(quote.maximumQuoteTtlMs) || quote.maximumQuoteTtlMs <= 0 || quote.maximumQuoteTtlMs > 20_000 ||
        !Number.isSafeInteger(maximumEvidenceAgeMs) || maximumEvidenceAgeMs <= 0 || maximumEvidenceAgeMs > 5_000 ||
        maximumPriceImpactBps < 0n || maximumPriceImpactBps > 300n ||
        minimumDepthMultipleBps < 20_000n) return null;
    return { quote, maximumEvidenceAgeMs, maximumPriceImpactBps, minimumDepthMultipleBps };
  } catch { return null; }
}

function getHandlers() {
  const supabaseUrl = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey = process.env.SUPABASE_ANON_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  const connectionConfig = [
    ["DATABASE_URL", process.env.DATABASE_URL],
    ["POSTGRES_URL", process.env.POSTGRES_URL],
    ["POSTGRES_URL_NON_POOLING", process.env.POSTGRES_URL_NON_POOLING],
  ].find((entry): entry is [string, string] => typeof entry[1] === "string" && entry[1].length > 0);
  const connectionString = connectionConfig?.[1];
  activeConnectionVariable = connectionConfig?.[0] ?? "NONE";
  try {
    activeDatabaseHost = connectionString ? new URL(connectionString).hostname : "UNAVAILABLE";
  } catch {
    activeDatabaseHost = "UNPARSEABLE";
  }
  if (!supabaseUrl || !anonKey || !connectionString) {
    throw new Error("Participant API runtime environment is incomplete");
  }
  if (!pool) {
    // pg-connection-string SSL URL parameters can override the explicit TLS
    // options below. Remove them so the official CA and strict verification
    // are always applied by node-postgres.
    const poolUrl = new URL(connectionString);
    for (const parameter of ["sslmode", "sslrootcert", "sslcert", "sslkey", "sslpassword"]) {
      poolUrl.searchParams.delete(parameter);
    }
    pool = new Pool({
      connectionString: poolUrl.toString(),
      ssl: { ca: SUPABASE_ROOT_CA_PEM, rejectUnauthorized: true },
      max: 5,
      idleTimeoutMillis: 10_000,
      connectionTimeoutMillis: 5_000,
    });
  }
  const verifyAccessToken = createSupabaseAccessTokenVerifier(supabaseUrl, anonKey);
  if (!registration) registration = createParticipantRegistrationHandler(
    pool, createSupabaseParticipantIdentityVerifier(supabaseUrl, anonKey),
    process.env.ABC_REFERRALS_ENABLED === "true",
  );
  if (!consent) consent = createParticipantConsentHandler(pool, verifyAccessToken);
  if (!status) status = createParticipantStatusHandler(
    pool, createSupabaseAccessTokenVerifier(supabaseUrl, anonKey),
  );
  const rpcTransport = process.env.ABC_ROBINHOOD_RPC_URL
    ? createRobinhoodRpcTransport(process.env.ABC_ROBINHOOD_RPC_URL)
    : null;
  if (!referrals) referrals = createParticipantReferralHandler(
    pool, createSupabaseAccessTokenVerifier(supabaseUrl, anonKey),
    process.env.ABC_REFERRALS_ENABLED === "true",
    async () => {
      if (!rpcTransport) return false;
      const chainId = BigInt(String(await rpcTransport("eth_chainId", [])));
      if (chainId !== BigInt(ABC_PONS_V4_MARKET.chainId)) return false;
      const addressWord = ABC_PONS_V4_MARKET.centralWallet.slice(2).toLowerCase().padStart(64, "0");
      const rawBalance = await rpcTransport("eth_call", [{
        to: ABC_PONS_V4_MARKET.quoteAssetAddress, data: "0x70a08231" + addressWord,
      }, "latest"]);
      if (typeof rawBalance !== "string" || !/^0x[0-9a-f]{64}$/i.test(rawBalance)) return false;
      const liquidityClient = await pool!.connect();
      try {
        const reserve = await liquidityClient.query<{ accounted: string }>(
          `SELECT (
             buyback_available_usdg + buyback_committed_usdg + operations_retained_usdg +
             COALESCE((SELECT sum(amount_usdg_atomic) FROM abc_private.referral_withdrawals
                       WHERE status='RESERVED_FOR_MANUAL_PAYOUT'),0)
           )::text AS accounted
           FROM abc_private.treasury_state WHERE singleton=true`,
        );
        if (!reserve.rows[0]) return false;
        return BigInt(rawBalance) >= BigInt(reserve.rows[0].accounted);
      } finally { liquidityClient.release(); }
    },
  );
  if (!quote) quote = createParticipantQuoteHandler({
    pool,
    verifyAccessToken: createSupabaseAccessTokenVerifier(supabaseUrl, anonKey),
    provider: rpcTransport ? createPonsV4ReadOnlyProvider(rpcTransport) : null,
    configuration: {
      chainId: ABC_PONS_V4_MARKET.chainId,
      protocolVersion: "UNISWAP_V4_PONS_HOOK",
      poolType: "UNISWAP_V4_SINGLETON",
      tokenAddress: ABC_PONS_V4_MARKET.tokenAddress,
      poolAddress: ABC_PONS_V4_MARKET.poolManagerAddress,
      poolId: ABC_PONS_V4_MARKET.poolId,
      hookAddress: ABC_PONS_V4_MARKET.hookAddress,
      quoteAssetAddress: ABC_PONS_V4_MARKET.quoteAssetAddress,
      tokenDecimals: ABC_PONS_V4_MARKET.expectedTokenDecimals,
      quoteAssetDecimals: ABC_PONS_V4_MARKET.expectedQuoteDecimals,
    },
    // Legacy quote issuance remains separately disabled; the new cycle quote path has its own production flag.
    // The database reserve check independently prevents quotes when verified USDG is unavailable.
    policy: buildQuoteApiPolicyFromEnvironment(),
    issueQuote: (request, policy) => issuePersistentQuote(pool!, request, policy),
  });
  if (!cycle) cycle = createParticipantCycleHandler({
    pool,
    verifyAccessToken: createSupabaseAccessTokenVerifier(supabaseUrl, anonKey),
    verifier: rpcTransport ? createSettlementVerifier(rpcTransport) : null,
    provider: rpcTransport ? createPonsV4ReadOnlyProvider(rpcTransport) : null,
    // ABC return quotes are driven by the verified manual inventory in the
    // approved ABC Treasury wallet. The feature gate and emergency pause control
    // this path; transfer signing/broadcasting retain their separate gates.
    quoteEnabled: productionGateEnabled("ABC_QUOTE_POLICY_ENABLED"),
    purchaseEnabled: productionGateEnabled("ABC_PARTICIPANT_PURCHASE_ENABLED"),
    returnEnabled: productionGateEnabled("ABC_PARTICIPANT_RETURN_ENABLED"),
    configuration: {
      chainId: ABC_PONS_V4_MARKET.chainId,
      protocolVersion: "UNISWAP_V4_PONS_HOOK",
      poolType: "UNISWAP_V4_SINGLETON",
      tokenAddress: ABC_PONS_V4_MARKET.tokenAddress,
      poolAddress: ABC_PONS_V4_MARKET.poolManagerAddress,
      poolId: ABC_PONS_V4_MARKET.poolId,
      hookAddress: ABC_PONS_V4_MARKET.hookAddress,
      quoteAssetAddress: ABC_PONS_V4_MARKET.quoteAssetAddress,
      tokenDecimals: ABC_PONS_V4_MARKET.expectedTokenDecimals,
      quoteAssetDecimals: ABC_PONS_V4_MARKET.expectedQuoteDecimals,
    },
  });
  if (!creatorFees) creatorFees = createCreatorFeeReconciliationHandler({
    pool,
    rpc: rpcTransport,
    secret: process.env.CRON_SECRET ?? null,
    verifyIdentity: createSupabaseParticipantIdentityVerifier(supabaseUrl, anonKey),
  });
  if (!leaderboard) leaderboard = createLeaderboardHandler(pool);
  if (!referralRetry) referralRetry = createReferralAccrualRetryHandler(
    pool, process.env.CRON_SECRET ?? null,
  );
  if (!treasuryMaintenance) treasuryMaintenance = createTreasuryMaintenanceHandler(
    pool, process.env.CRON_SECRET ?? null, rpcTransport,
    async () => {
      const enabled = process.env.ABC_PARTICIPANT_ABC_TRANSFERS_ENABLED === "true" &&
        process.env.ABC_EXECUTION_ENABLED === "true" && process.env.ABC_SIGNING_ENABLED === "true" &&
        process.env.ABC_BROADCASTING_ENABLED === "true" && process.env.ABC_EMERGENCY_PAUSED === "false";
      const missing: string[] = [];
      if (!rpcTransport) missing.push("ABC_ROBINHOOD_RPC_URL");
      if (enabled) for (const name of [
        "ABC_MARKET_BUYBACK_PRIVATE_KEY",
        "ABC_PARTICIPANT_TRANSFER_MAX_GAS_LIMIT",
        "ABC_PARTICIPANT_TRANSFER_MAX_FEE_PER_GAS_WEI",
        "ABC_PARTICIPANT_TRANSFER_MAX_PRIORITY_FEE_PER_GAS_WEI",
      ]) if (!process.env[name]) missing.push(name);
      const returnSignerPreflight = verifyAbcReturnWalletSigner(
        process.env.ABC_MARKET_BUYBACK_PRIVATE_KEY,
        ABC_PONS_V4_MARKET.marketBuybackWallet as `0x${string}`,
      );
      const signerConfiguration = {
        abcReturnWalletSigner: returnSignerPreflight.status,
        abcReturnWalletAddress: ABC_PONS_V4_MARKET.marketBuybackWallet,
        centralTreasuryRefundSigner: process.env.ABC_CENTRAL_TREASURY_PRIVATE_KEY ? "CONFIGURED" : "NOT_CONFIGURED",
        centralTreasuryAddress: ABC_PONS_V4_MARKET.centralWallet, transfersEnabled: enabled,
      };
      if (missing.length) return { status: "CONFIGURATION_INCOMPLETE", missing, signerConfiguration, executionEnabled: enabled };
      if (enabled && returnSignerPreflight.status !== "VERIFIED") {
        return { status: "CONFIGURATION_INCOMPLETE", missing: ["ABC_RETURN_WALLET_SIGNER_IDENTITY"], signerConfiguration, executionEnabled: enabled };
      }
      try {
        const result = await runAutomatedParticipantPayouts(pool!, rpcTransport!);
        return { ...result, signerConfiguration };
      } catch (error) {
        return { status: "FAILED", reason: error instanceof Error ? error.message : "ABC_TRANSFER_AUTOMATION_FAILED", signerConfiguration };
      }
    },
  );
  if (!adminCycleControls) adminCycleControls = createAdminCycleControlsHandler({
    pool,
    verifyIdentity: createSupabaseParticipantIdentityVerifier(supabaseUrl, anonKey),
  });
  return { registration, consent, status, referrals, quote, cycle, creatorFees, referralRetry, treasuryMaintenance, leaderboard, adminCycleControls, pool, verifyAccessToken };
}

async function toRequest(incoming: IncomingMessage): Promise<Request | Response> {
  const headers = new Headers();
  for (const [name, value] of Object.entries(incoming.headers)) {
    if (typeof value === "string") headers.set(name, value);
    else if (Array.isArray(value)) headers.set(name, value.join(", "));
  }
  const method = incoming.method ?? "GET";
  let body: string | undefined;
  if (method !== "GET" && method !== "HEAD") {
    const declaredLength = Number(incoming.headers["content-length"] ?? 0);
    if (Number.isFinite(declaredLength) && declaredLength > 8_192) {
      return new Response(JSON.stringify({ error: "REQUEST_TOO_LARGE" }), {
        status: 413, headers: { "content-type": "application/json", "cache-control": "no-store" },
      });
    }
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of incoming) {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      size += buffer.length;
      if (size > 8_192) {
        return new Response(JSON.stringify({ error: "REQUEST_TOO_LARGE" }), {
          status: 413, headers: { "content-type": "application/json", "cache-control": "no-store" },
        });
      }
      chunks.push(buffer);
    }
    body = Buffer.concat(chunks).toString("utf8");
  }
  return new Request("http://localhost" + (incoming.url ?? "/"), {
    method, headers, ...(body === undefined ? {} : { body }),
  });
}

/** Vercel Node function adapter for the existing participant application handlers. */
export async function handleVercelParticipantEndpoint(
  endpoint: "register" | "consent" | "status" | "referrals" | "quote" | "cycle" | "creator-fees" | "referral-retry" | "treasury-maintenance" | "leaderboard" | "admin-cycles",
  incoming: IncomingMessage,
  outgoing: ServerResponse,
): Promise<void> {
  try {
    const request = await toRequest(incoming);
    const countryGatedEndpoints = new Set(["register", "consent", "referrals", "quote", "cycle"]);
    const countryDecision = request instanceof Response || !countryGatedEndpoints.has(endpoint)
      ? null
      : checkParticipantCountry(request.headers, process.env.VERCEL_ENV === "production", process.env.ABC_ALLOWED_COUNTRY_CODES ?? "");
    const handlers = getHandlers();
    const requiresConsent = new Set(["register", "referrals", "quote", "cycle"]);
    const consentAccepted = request instanceof Response || endpoint === "consent" || !requiresConsent.has(endpoint) || !request.headers.has("authorization")
      ? true
      : await hasCurrentParticipantConsent(handlers.pool, request, handlers.verifyAccessToken);
    const response = request instanceof Response
      ? request
      : countryDecision && !countryDecision.allowed
        ? new Response(JSON.stringify({
            error: countryDecision.error,
            ...(countryDecision.countryCode ? { countryCode: countryDecision.countryCode } : {}),
          }), { status: countryDecision.status, headers: { "content-type": "application/json", "cache-control": "no-store" } })
      : !consentAccepted
        ? new Response(JSON.stringify({ error: "CURRENT_PARTICIPANT_CONSENT_REQUIRED" }), { status: 428, headers: { "content-type": "application/json", "cache-control": "no-store" } })
      : endpoint === "register"
        ? await handlers.registration(request)
        : endpoint === "consent"
          ? await handlers.consent(request)
        : endpoint === "status"
          ? await handlers.status(request)
          : endpoint === "referrals"
            ? await handlers.referrals(request)
            : endpoint === "quote"
              ? await handlers.quote(request)
              : endpoint === "cycle"
                ? await handlers.cycle(request)
                : endpoint === "creator-fees"
                  ? await handlers.creatorFees(request)
                  : endpoint === "referral-retry"
                    ? await handlers.referralRetry(request)
                    : endpoint === "leaderboard"
                      ? await handlers.leaderboard(request)
                      : endpoint === "admin-cycles"
                        ? await handlers.adminCycleControls(request)
                        : await handlers.treasuryMaintenance(request);
    outgoing.writeHead(response.status, Object.fromEntries(response.headers.entries()));
    outgoing.end(Buffer.from(await response.arrayBuffer()));
  } catch (error) {
    const failure = error as { code?: unknown; name?: unknown };
    console.error("[abc-participant-runtime] endpoint-failed", {
      connectionVariable: activeConnectionVariable,
      databaseHost: activeDatabaseHost,
      code: typeof failure?.code === "string" ? failure.code : "UNCLASSIFIED",
      name: typeof failure?.name === "string" ? failure.name : "Error",
    });
    const body = JSON.stringify({ error: "PARTICIPANT_SERVICE_TEMPORARILY_UNAVAILABLE" });
    outgoing.writeHead(503, {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    });
    outgoing.end(body);
  }
}
