import { Pool } from "pg";
import { checkParticipantCountry } from "./participant-country-gate.js";
import { createParticipantConsentHandler, hasCurrentParticipantConsent } from "./participant-consent-api.js";
import { keccak256, toFunctionSelector } from "viem";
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
import { createParticipantSettlementHandler, createTreasurySettlementOperatorHandler } from "./settlement-api.js";
import { createCreatorFeeReconciliationHandler } from "./creator-fee-reconciliation.js";
import { createParticipantReferralHandler } from "./referral-api.js";
import { createReferralAccrualRetryHandler } from "./referral-retry-api.js";
import { createTreasuryMaintenanceHandler } from "./treasury-maintenance-api.js";
import { createPrivateKeyDigestSigner } from "./private-key-digest-signer.js";
import { createTransactionSigner } from "./transaction-signer.js";
import { createVaultPolicySigner } from "./vault-policy-signer.js";
import { createPostgresControlledExecutor } from "./execution-runtime.js";
import { processDueParticipantCyclePayouts, reconcileSubmittedVaultPayouts } from "./participant-cycle-payout-worker.js";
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
let settlement: ReturnType<typeof createParticipantSettlementHandler> | undefined;
let treasurySettlements: ReturnType<typeof createTreasurySettlementOperatorHandler> | undefined;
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

/** Lazy, explicitly gated automation using two separate protected runtime signing keys. */
async function runAutomatedParticipantPayouts(pool: Pool, rpc: ReturnType<typeof createRobinhoodRpcTransport>) {
  const rpcChainId = await rpc("eth_chainId", []);
  if (BigInt(String(rpcChainId)) !== 4663n) throw new Error("Automated payout RPC is not connected to Robinhood Chain 4663");
  const executorAddress = process.env.ABC_PAYOUT_EXECUTOR_ADDRESS || "";
  const vaultAddress = process.env.ABC_PAYOUT_VAULT_ADDRESS || "";
  if (!/^0x[0-9a-f]{40}$/i.test(executorAddress) || !/^0x[0-9a-f]{40}$/i.test(vaultAddress)) {
    throw new Error("Vault executor and address are required to reconcile submitted payouts");
  }
  // Receipt recovery remains active even when new signing and broadcasting are paused.
  const reconciliation = await reconcileSubmittedVaultPayouts({
    pool, rpc, executorAddress, vaultAddress, limit: 25,
  });
  const enabled = process.env.ABC_AUTOMATED_PAYOUTS_ENABLED === "true" &&
    process.env.ABC_EXECUTION_ENABLED === "true" &&
    process.env.ABC_SIGNING_ENABLED === "true" &&
    process.env.ABC_BROADCASTING_ENABLED === "true" &&
    process.env.ABC_EMERGENCY_PAUSED === "false";
  if (!enabled) return { status: "DISABLED", reconciliation };
  const policySignerAddress = process.env.ABC_PAYOUT_POLICY_SIGNER_ADDRESS || "";
  const executorPrivateKey = process.env.ABC_PAYOUT_EXECUTOR_PRIVATE_KEY || "";
  const policyPrivateKey = process.env.ABC_PAYOUT_POLICY_PRIVATE_KEY || "";
  const approvedTreasuryOwner = "0xDD9bf2400F154f5fE67eA0C553652BeB53b478b1";
  if (ABC_PONS_V4_MARKET.executionTreasuryWallet.toLowerCase() !== approvedTreasuryOwner.toLowerCase()) {
    throw new Error("Treasury owner address differs from the approved ABC owner wallet");
  }
  if (!/^0x[0-9a-f]{40}$/i.test(executorAddress) ||
      !/^0x[0-9a-f]{40}$/i.test(vaultAddress) ||
      !/^0x[0-9a-f]{40}$/i.test(policySignerAddress) ||
      !/^0x[0-9a-f]{64}$/i.test(executorPrivateKey) ||
      !/^0x[0-9a-f]{64}$/i.test(policyPrivateKey) ||
      executorAddress.toLowerCase() === policySignerAddress.toLowerCase() ||
      executorAddress.toLowerCase() === ABC_PONS_V4_MARKET.executionTreasuryWallet.toLowerCase() ||
      policySignerAddress.toLowerCase() === ABC_PONS_V4_MARKET.executionTreasuryWallet.toLowerCase()) {
    throw new Error("Automated payout requires separate executor and policy private keys and three distinct wallet identities");
  }
  const vaultCode = await rpc("eth_getCode", [vaultAddress, "latest"]);
  const expectedVaultCodeHash = process.env.ABC_PAYOUT_VAULT_RUNTIME_CODE_HASH || "";
  if (typeof vaultCode !== "string" || !/^0x[0-9a-f]+$/i.test(vaultCode) || vaultCode === "0x" ||
      !/^0x[0-9a-f]{64}$/i.test(expectedVaultCodeHash) ||
      keccak256(vaultCode as `0x${string}`).toLowerCase() !== expectedVaultCodeHash.toLowerCase()) {
    throw new Error("Recipient treasury vault runtime bytecode does not match the pinned deployed artifact");
  }
  const readVaultWord = async (signature: string): Promise<bigint> => {
    const data = toFunctionSelector(signature);
    const result = await rpc("eth_call", [{ to: vaultAddress, data }, "latest"]);
    if (typeof result !== "string" || !/^0x[0-9a-f]{64}$/i.test(result)) {
      throw new Error("Vault configuration getter returned invalid data: " + signature);
    }
    return BigInt(result);
  };
  const [ownerWord, executorWord, policySignerWord, tokenWord, maxPayout, pausedWord] = await Promise.all([
    readVaultWord("owner()"), readVaultWord("payoutExecutor()"),
    readVaultWord("payoutSigner()"), readVaultWord("usdg()"),
    readVaultWord("maxPayoutAmount()"), readVaultWord("paused()"),
  ]);
  const wordAddress = (word: bigint) => "0x" + word.toString(16).padStart(64, "0").slice(-40);
  if (wordAddress(ownerWord).toLowerCase() !== ABC_PONS_V4_MARKET.executionTreasuryWallet.toLowerCase() ||
      wordAddress(executorWord).toLowerCase() !== executorAddress.toLowerCase() ||
      wordAddress(policySignerWord).toLowerCase() !== policySignerAddress.toLowerCase() ||
      wordAddress(tokenWord).toLowerCase() !== ABC_PONS_V4_MARKET.quoteAssetAddress.toLowerCase() ||
      maxPayout < 105_000_000n || pausedWord !== 0n) {
    throw new Error("Deployed recipient treasury vault configuration does not match the approved ABC policy");
  }
  const executorDigestSigner = createPrivateKeyDigestSigner({
    privateKey: executorPrivateKey,
    expectedAddress: executorAddress as `0x${string}`,
  });
  const policyDigestSigner = createPrivateKeyDigestSigner({
    privateKey: policyPrivateKey,
    expectedAddress: policySignerAddress as `0x${string}`,
  });
  if (executorDigestSigner.address.toLowerCase() === policyDigestSigner.address.toLowerCase()) {
    throw new Error("Executor and policy signing keys must derive different wallet addresses");
  }
  const signer = createTransactionSigner({ digestSigner: executorDigestSigner });
  const policySigner = createVaultPolicySigner({
    digestSigner: policyDigestSigner,
    usdgTokenAddress: ABC_PONS_V4_MARKET.quoteAssetAddress as `0x${string}`,
  });
  const maxGasLimit = requiredAtomicEnvironment("ABC_PAYOUT_MAX_GAS_LIMIT");
  const maxFeePerGasWei = requiredAtomicEnvironment("ABC_PAYOUT_MAX_FEE_PER_GAS_WEI");
  const maxPriorityFeePerGasWei = requiredAtomicEnvironment("ABC_PAYOUT_MAX_PRIORITY_FEE_PER_GAS_WEI");
  if (maxGasLimit > 250_000n || maxFeePerGasWei > 100_000_000_000n ||
      maxPriorityFeePerGasWei > 10_000_000_000n || maxPriorityFeePerGasWei > maxFeePerGasWei) {
    throw new Error("Automated payout fee and gas caps exceed the server-side treasury policy");
  }
  const getPolicy = async () => ({
    environment: process.env.VERCEL_ENV === "production" ? "production" as const : "test" as const,
    chainId: 4663,
    executionEnabled: process.env.ABC_EXECUTION_ENABLED === "true",
    signingEnabled: process.env.ABC_SIGNING_ENABLED === "true",
    broadcastingEnabled: process.env.ABC_BROADCASTING_ENABLED === "true",
    quoteIssuanceEnabled: process.env.ABC_QUOTE_POLICY_ENABLED === "true",
    emergencyPaused: process.env.ABC_EMERGENCY_PAUSED !== "false",
    maxGasLimit,
    maxFeePerGasWei,
    maxPriorityFeePerGasWei,
    maxUsdGPerTransactionAtomic: 105_000_000n,
    allowedTargets: [vaultAddress],
    allowedFunctionSelectors: [toFunctionSelector("executePayout(address,uint256,bytes32,uint256,uint256,bytes)")],
  });
  const executor = createPostgresControlledExecutor({
    pool,
    getPolicy,
    signer,
    broadcaster: {
      async broadcastRawTransaction(rawTransaction: string) {
        const result = await rpc("eth_sendRawTransaction", [rawTransaction]);
        if (typeof result !== "string" || !/^0x[0-9a-f]{64}$/i.test(result)) {
          throw new Error("Robinhood RPC returned an invalid transaction hash");
        }
        return result;
      },
    },
  });
  const execution = await processDueParticipantCyclePayouts({
    pool, rpc, executor, policySigner, executorAddress, vaultAddress, limit: 10,
  });
  return { status: "AUTOMATED", reconciliation, execution };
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
  if (!referrals) referrals = createParticipantReferralHandler(
    pool, createSupabaseAccessTokenVerifier(supabaseUrl, anonKey),
    process.env.ABC_REFERRALS_ENABLED === "true",
  );
  const rpcTransport = process.env.ABC_ROBINHOOD_RPC_URL
    ? createRobinhoodRpcTransport(process.env.ABC_ROBINHOOD_RPC_URL)
    : null;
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
    // Fail closed until the treasury market-buyback leg is implemented and verified.
    // The legacy participant ABC-to-central-wallet return is not the approved workflow.
    quoteEnabled: false,
    purchaseEnabled: productionGateEnabled("ABC_PARTICIPANT_PURCHASE_ENABLED"),
    returnEnabled: false,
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
  if (!settlement) settlement = createParticipantSettlementHandler({
    pool,
    verifyAccessToken: createSupabaseAccessTokenVerifier(supabaseUrl, anonKey),
    verifier: rpcTransport ? createSettlementVerifier(rpcTransport) : null,
    rpc: rpcTransport,
  });
  if (!treasurySettlements) treasurySettlements = createTreasurySettlementOperatorHandler({
    pool,
    verifier: rpcTransport ? createSettlementVerifier(rpcTransport) : null,
    rpc: rpcTransport,
    verifyIdentity: createSupabaseParticipantIdentityVerifier(supabaseUrl, anonKey),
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
      const missing: string[] = [];
      if (!rpcTransport) missing.push("ABC_ROBINHOOD_RPC_URL");
      if (!process.env.ABC_PAYOUT_VAULT_ADDRESS) missing.push("ABC_PAYOUT_VAULT_ADDRESS");
      if (!process.env.ABC_PAYOUT_EXECUTOR_ADDRESS) missing.push("ABC_PAYOUT_EXECUTOR_ADDRESS");
      const executionEnabled = process.env.ABC_AUTOMATED_PAYOUTS_ENABLED === "true" &&
        process.env.ABC_EXECUTION_ENABLED === "true" &&
        process.env.ABC_SIGNING_ENABLED === "true" &&
        process.env.ABC_BROADCASTING_ENABLED === "true" &&
        process.env.ABC_EMERGENCY_PAUSED === "false";
      const signerConfiguration = {
        executor: process.env.ABC_PAYOUT_EXECUTOR_PRIVATE_KEY ? "CONFIGURED" : "NOT_CONFIGURED",
        policy: process.env.ABC_PAYOUT_POLICY_PRIVATE_KEY ? "CONFIGURED" : "NOT_CONFIGURED",
        executorAddress: process.env.ABC_PAYOUT_EXECUTOR_ADDRESS ? "CONFIGURED" : "NOT_CONFIGURED",
        policyAddress: process.env.ABC_PAYOUT_POLICY_SIGNER_ADDRESS ? "CONFIGURED" : "NOT_CONFIGURED",
      };
      if (executionEnabled) {
        if (signerConfiguration.executor === "NOT_CONFIGURED") missing.push("ABC_PAYOUT_EXECUTOR_PRIVATE_KEY");
        if (signerConfiguration.policy === "NOT_CONFIGURED") missing.push("ABC_PAYOUT_POLICY_PRIVATE_KEY");
        if (!process.env.ABC_PAYOUT_POLICY_SIGNER_ADDRESS) missing.push("ABC_PAYOUT_POLICY_SIGNER_ADDRESS");
      }
      if (missing.length) return {
        status: "CONFIGURATION_INCOMPLETE",
        missing,
        signerConfiguration,
        executionEnabled,
      };
      if (!rpcTransport) return {
        status: "CONFIGURATION_INCOMPLETE",
        missing: ["ABC_ROBINHOOD_RPC_URL"],
        signerConfiguration,
        executionEnabled,
      };
      try {
        const result = await runAutomatedParticipantPayouts(pool!, rpcTransport);
        return { ...result, signerConfiguration };
      } catch (error) {
        return {
          status: "FAILED",
          reason: error instanceof Error ? error.message : "PAYOUT_AUTOMATION_FAILED",
          signerConfiguration,
        };
      }
    },
  );
  if (!adminCycleControls) adminCycleControls = createAdminCycleControlsHandler({
    pool,
    verifyIdentity: createSupabaseParticipantIdentityVerifier(supabaseUrl, anonKey),
  });
  return { registration, consent, status, referrals, quote, cycle, settlement, treasurySettlements, creatorFees, referralRetry, treasuryMaintenance, leaderboard, adminCycleControls, pool, verifyAccessToken };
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
  endpoint: "register" | "consent" | "status" | "referrals" | "quote" | "cycle" | "settlement" | "treasury-settlements" | "creator-fees" | "referral-retry" | "treasury-maintenance" | "leaderboard" | "admin-cycles",
  incoming: IncomingMessage,
  outgoing: ServerResponse,
): Promise<void> {
  try {
    const request = await toRequest(incoming);
    const countryGatedEndpoints = new Set(["register", "consent", "referrals", "quote", "cycle", "settlement"]);
    const countryDecision = request instanceof Response || !countryGatedEndpoints.has(endpoint)
      ? null
      : checkParticipantCountry(request.headers, process.env.VERCEL_ENV === "production", process.env.ABC_ALLOWED_COUNTRY_CODES ?? "");
    const handlers = getHandlers();
    const requiresConsent = new Set(["register", "referrals", "quote", "cycle", "settlement"]);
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
                : endpoint === "settlement"
                  ? await handlers.settlement(request)
                : endpoint === "treasury-settlements"
                  ? await handlers.treasurySettlements(request)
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
