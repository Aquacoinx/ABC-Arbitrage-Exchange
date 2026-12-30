import { randomUUID } from "node:crypto";
import type { AccessTokenVerifier } from "./participant-api.js";
import type { SqlPool } from "./quote-issuer.js";
import type { createSettlementVerifier } from "./settlement-verifier.js";
import type { QuoteMarketConfiguration, TrustedCycleQuoteProvider, TrustedCycleQuoteEvidence } from "./participant-quote-api.js";
import { calculateDynamicQuoteTerms, MIN_DYNAMIC_WAIT_MS } from "../domain/dynamic-quote.js";
import { WAIT_BANDS, type WaitBandId } from "../domain/wait-bands.js";
import { encodeAbcPurchaseCalldata, encodeAbcReturnTransferCalldata } from "./pons-v4-purchase-calldata.js";
import { encodeAbcMarketSwapCalldata } from "./pons-v4-market-swap-calldata.js";
import { ABC_PONS_V4_MARKET as market } from "./abc-pons-v4-market.js";
import { MAX_CYCLE_PURCHASE_USDG_ATOMIC } from "../domain/participant-cycle.js";

const MAX_ROLLING_24H_PURCHASE_USDG_ATOMIC = 100_000_000n;

type CycleVerifier = ReturnType<typeof createSettlementVerifier>;
interface CycleRow {
  id: string; trader_id: string; wallet_address: string; status: string;
  purchase_tx_hash: string; purchase_block_number: string; purchase_block_timestamp: Date;
  purchase_swap_log_index: number; purchase_abc_log_index: number; purchase_usdg_log_indices: number[];
  purchase_cost_usdg_atomic: string; abc_acquired_atomic: string;
  purchase_gas_cost_wei: string; purchase_execution_cost_usdg_atomic: string;
  hold_eligible_at: Date; selected_wait_band: WaitBandId | null;
  estimated_settlement_wait_ms: string | null; return_bps: number | null;
  additional_return_usdg_atomic: string | null; total_payout_usdg_atomic: string | null;
  reserved_usdg_atomic?: string | null; execution_cost_reserve_usdg_atomic?: string | null;
  return_quote_expires_at: Date | null; return_tx_hash: string | null;
  market_sell_value_usdg_atomic?: string | null;
  payout_queue_entered_at?: Date | null; estimated_payout_at?: Date | null;
  payout_queue_position?: number | null;
  return_block_number: string | null; return_block_timestamp: Date | null;
}
export interface ParticipantCycleApiDependencies {
  pool: SqlPool;
  verifyAccessToken: AccessTokenVerifier;
  verifier: CycleVerifier | null;
  provider: TrustedCycleQuoteProvider | null;
  configuration: QuoteMarketConfiguration | null;
  quoteEnabled?: boolean;
  purchaseEnabled?: boolean;
  returnEnabled?: boolean;
  now?: () => number;
}
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const TX = /^0x[0-9a-f]{64}$/i;
const BANDS = new Set<string>(WAIT_BANDS.map((band) => band.id));
const json = (status: number, body: Record<string, unknown>) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "private, no-store", vary: "authorization" } });

function evidenceIsTrusted(
  evidence: TrustedCycleQuoteEvidence,
  config: QuoteMarketConfiguration | null,
  input: bigint,
  abcQuantityAtomic: bigint,
  now: number,
): boolean {
  if (!config) return false;
  const fees = evidence.hookFeeConfiguration;
  return evidence.source === "PONS_FAMILY" &&
    evidence.chainId === config.chainId &&
    evidence.protocolVersion === config.protocolVersion &&
    evidence.poolType === config.poolType &&
    evidence.tokenAddress.toLowerCase() === config.tokenAddress.toLowerCase() &&
    evidence.poolAddress.toLowerCase() === config.poolAddress.toLowerCase() &&
    evidence.poolId.toLowerCase() === config.poolId.toLowerCase() &&
    evidence.hookAddress.toLowerCase() === config.hookAddress.toLowerCase() &&
    evidence.quoteAssetAddress.toLowerCase() === config.quoteAssetAddress.toLowerCase() &&
    evidence.tokenDecimals === config.tokenDecimals &&
    evidence.quoteAssetDecimals === config.quoteAssetDecimals &&
    evidence.poolIdentityVerified === true &&
    evidence.inputUsdGAtomic === input &&
    evidence.expectedAbcOutputAtomic === abcQuantityAtomic &&
    evidence.minimumAbcOutputAtomic > 0n &&
    evidence.expectedUsdGReturnAtomic > 0n &&
    evidence.minimumUsdGReturnAtomic > 0n &&
    evidence.minimumUsdGReturnAtomic <= evidence.expectedUsdGReturnAtomic &&
    evidence.executionCostsUsdGAtomic > 0n &&
    evidence.availableDepthUsdGAtomic * 10_000n >= input * 20_000n &&
    evidence.priceImpactBps >= 0n && evidence.priceImpactBps <= 300n &&
    !!fees && fees.creatorTaxBps === 200 && fees.protocolFeeShareBps === 3000 &&
    fees.hookFeeBps === 100 && fees.creatorFeeBps === 270 && fees.protocolFeeBps === 30 &&
    fees.buybackBurnBps === 5000 && fees.maxInternalPriceImpactBps === 300 &&
    fees.buybackEnabled === false &&
    Number.isSafeInteger(evidence.observedAtMs) && evidence.observedAtMs <= now &&
    now - evidence.observedAtMs <= 5_000 &&
    Number.isSafeInteger(evidence.expiresAtMs) && evidence.expiresAtMs > now;
}

function evidenceForStorage(e: TrustedCycleQuoteEvidence): Record<string, unknown> {
  return {
    source: e.source, chainId: e.chainId, protocolVersion: e.protocolVersion, poolType: e.poolType,
    tokenAddress: e.tokenAddress.toLowerCase(), poolAddress: e.poolAddress.toLowerCase(),
    poolId: e.poolId.toLowerCase(), hookAddress: e.hookAddress.toLowerCase(),
    quoteAssetAddress: e.quoteAssetAddress.toLowerCase(), tokenDecimals: e.tokenDecimals,
    quoteAssetDecimals: e.quoteAssetDecimals, expectedUsdGReturnAtomic: e.expectedUsdGReturnAtomic.toString(),
    minimumUsdGReturnAtomic: e.minimumUsdGReturnAtomic.toString(),
    executionCostsUsdGAtomic: e.executionCostsUsdGAtomic.toString(),
    priceImpactBps: e.priceImpactBps.toString(),
    availableDepthUsdGAtomic: e.availableDepthUsdGAtomic.toString(),
    observedAtMs: e.observedAtMs, expiresAtMs: e.expiresAtMs,
    hookFeeConfiguration: e.hookFeeConfiguration ? {
      ...e.hookFeeConfiguration, buybackVestingSeconds: e.hookFeeConfiguration.buybackVestingSeconds.toString(),
    } : null,
    // Raw provider execution metadata may contain bigint values; the normalized gas cost is stored above.
  };
}

/** Releases expired pre-return reservations. No ABC has been transferred at this stage. */
export async function releaseExpiredParticipantCycleQuotes(
  pool: SqlPool,
  limit = 100,
  now = new Date(),
): Promise<{ releasedCycles: number; releasedUsdGAtomic: bigint }> {
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 1_000) throw new Error("INVALID_CYCLE_EXPIRY_BATCH");
  const client = await pool.connect();
  let open = false;
  try {
    await client.query("BEGIN ISOLATION LEVEL READ COMMITTED"); open = true;
    const treasury = await client.query("SELECT singleton FROM abc_private.treasury_state WHERE singleton=true FOR UPDATE");
    if (!treasury.rows[0]) throw new Error("TREASURY_STATE_UNAVAILABLE");
    const expired = await client.query<{ id: string; reserved_usdg_atomic: string }>(
      `WITH expired AS (
         SELECT id,reserved_usdg_atomic
           FROM abc_private.participant_cycles
          WHERE status='RETURN_QUOTED' AND reserved_usdg_atomic IS NOT NULL
            AND return_quote_expires_at <= $1::timestamptz - interval '30 minutes'
          ORDER BY return_quote_expires_at,id
          LIMIT $2
          FOR UPDATE SKIP LOCKED
       ), reset AS (
         UPDATE abc_private.participant_cycles c
            SET status='HOLD_ELIGIBLE',reserved_usdg_atomic=NULL,
                return_quote_expires_at=NULL,selected_wait_band=NULL,
                estimated_settlement_wait_ms=NULL,return_bps=NULL,
                additional_return_usdg_atomic=NULL,total_payout_usdg_atomic=NULL,
                execution_cost_reserve_usdg_atomic=NULL,quote_evidence=NULL,
                updated_at=clock_timestamp()
           FROM expired e
          WHERE c.id=e.id
          RETURNING c.id,e.reserved_usdg_atomic::text
       )
       SELECT id,reserved_usdg_atomic FROM reset`,
      [now,limit],
    );
    const released = expired.rows.reduce((sum,row)=>sum+BigInt(row.reserved_usdg_atomic),0n);
    if (released > 0n) {
      const update = await client.query(
        `UPDATE abc_private.treasury_state
            SET buyback_available_usdg=buyback_available_usdg+$1,
                buyback_committed_usdg=buyback_committed_usdg-$1,
                updated_at=clock_timestamp()
          WHERE singleton=true AND buyback_committed_usdg >= $1
          RETURNING singleton`,
        [released.toString()],
      );
      if (update.rowCount !== 1) throw new Error("EXPIRED_CYCLE_RESERVE_RELEASE_FAILED");
      for (const row of expired.rows) {
        const journalId = randomUUID();
        await client.query(
          `INSERT INTO abc_private.treasury_ledger
             (journal_id,account,delta_usdg_atomic,event_type,reference_id,idempotency_key)
           VALUES
             ($1,'BUYBACK_AVAILABLE',$2,'RESERVATION_RELEASE',$3,$4),
             ($1,'BUYBACK_COMMITTED',$5,'RESERVATION_RELEASE',$3,$6)`,
          [journalId,row.reserved_usdg_atomic,row.id,`cycle-expiry:${row.id}:${journalId}:available`,
           (-BigInt(row.reserved_usdg_atomic)).toString(),`cycle-expiry:${row.id}:${journalId}:committed`],
        );
      }
    }
    await client.query("COMMIT"); open = false;
    return { releasedCycles: expired.rows.length, releasedUsdGAtomic: released };
  } catch(error) {
    if(open){try{await client.query("ROLLBACK");}catch{/* preserve original */}}
    throw error;
  } finally { client.release(); }
}

export function createParticipantCycleHandler(deps: ParticipantCycleApiDependencies) {
  return async (request: Request): Promise<Response> => {
    if (request.method !== "POST") return json(405, { error: "METHOD_NOT_ALLOWED" });
    const bearer = /^Bearer (\S+)$/i.exec(request.headers.get("authorization") ?? "");
    if (!bearer) return json(401, { error: "AUTHENTICATION_REQUIRED" });
    const identity = await deps.verifyAccessToken(bearer[1]!);
    if (!identity) return json(401, { error: "INVALID_SESSION" });
    if (!deps.verifier) return json(503, { error: "READ_ONLY_CHAIN_VERIFIER_UNAVAILABLE" });
    let body: unknown;
    try { body = await request.json(); } catch { return json(400, { error: "INVALID_JSON" }); }
    if (!body || typeof body !== "object" || Array.isArray(body)) return json(400, { error: "INVALID_REQUEST" });
    const input = body as Record<string, unknown>;
    const action = input.action;
    const now = (deps.now ?? Date.now)();
    if (!Number.isSafeInteger(now) || now < 0) return json(503, { error: "CLOCK_UNAVAILABLE" });
    if (action === "status" || action === "quote") {
      try { await releaseExpiredParticipantCycleQuotes(deps.pool, 1_000, new Date(now)); }
      catch { return json(503, { error: "CYCLE_RESERVATION_MAINTENANCE_UNAVAILABLE" }); }
    }

    // Private participant market execution preparation. This returns unsigned calldata only;
    // the connected participant wallet remains responsible for approvals, signing and broadcast.
    if (action === "prepare-market-swap") {
      const side = input.side;
      const amountRaw = input.amountAtomic;
      if ((side !== "BUY" && side !== "SELL") || typeof amountRaw !== "string" || !/^\\d{1,38}$/.test(amountRaw)) {
        return json(400, { error: "VALID_MARKET_SWAP_SIDE_AND_AMOUNT_REQUIRED" });
      }
      const amount = BigInt(amountRaw);
      if (amount <= 0n || amount >= (1n << 128n)) return json(400, { error: "MARKET_SWAP_AMOUNT_OUT_OF_RANGE" });
      if (!deps.provider || !deps.configuration) return json(503, { error: "TRUSTED_PONS_MARKET_PROVIDER_NOT_CONFIGURED" });
      const client = await deps.pool.connect();
      try {
        const traderResult = await client.query<{ wallet_address: string }>(
          "SELECT wallet_address FROM abc_private.traders WHERE auth_user_id=$1 AND status='ACTIVE'",
          [identity.id],
        );
        const trader = traderResult.rows[0];
        if (!trader) return json(404, { error: "ACTIVE_PARTICIPANT_NOT_FOUND" });
        let evidence: TrustedCycleQuoteEvidence;
        let quoteInputUsdG: bigint;
        if (side === "BUY") {
          quoteInputUsdG = amount;
          evidence = await deps.provider.readCycleEvidence(deps.configuration, quoteInputUsdG, trader.wallet_address);
        } else {
          // First obtain the exact sell-side USDG output, then re-read at that USDG
          // notional so the provider's depth guard is applied to this sell size.
          const seed = await deps.provider.readCycleEvidence(deps.configuration, 1_000_000n, trader.wallet_address, amount);
          quoteInputUsdG = seed.expectedUsdGReturnAtomic;
          if (quoteInputUsdG <= 0n) return json(503, { error: "LIVE_PONS_SELL_QUOTE_UNAVAILABLE" });
          evidence = await deps.provider.readCycleEvidence(deps.configuration, quoteInputUsdG, trader.wallet_address, amount);
        }
        if (!evidenceIsTrusted(evidence, deps.configuration, quoteInputUsdG,
            side === "BUY" ? evidence.expectedAbcOutputAtomic : amount, now)) {
          return json(503, { error: "LIVE_PONS_MARKET_SWAP_EVIDENCE_FAILED_VALIDATION" });
        }
        const deadlineSeconds = BigInt(Math.floor(now / 1_000) + 120);
        const minimumOutputAtomic = side === "BUY"
          ? evidence.minimumAbcOutputAtomic : evidence.minimumUsdGReturnAtomic;
        const transaction = encodeAbcMarketSwapCalldata({
          side, amountInAtomic: amount, minimumOutputAtomic, deadlineSeconds,
        });
        return json(200, {
          source: "PONS_FAMILY", side, executable: true, signed: false, broadcast: false,
          chainId: 4663, poolId: evidence.poolId,
          transaction, amountInAtomic: amount.toString(),
          expectedOutputAtomic: (side === "BUY" ? evidence.expectedAbcOutputAtomic : evidence.expectedUsdGReturnAtomic).toString(),
          minimumOutputAtomic: minimumOutputAtomic.toString(),
          inputToken: side === "BUY" ? deps.configuration.quoteAssetAddress : deps.configuration.tokenAddress,
          outputToken: side === "BUY" ? deps.configuration.tokenAddress : deps.configuration.quoteAssetAddress,
          routerAddress: market.universalRouterAddress, permit2Address: market.permit2Address,
          observedAt: new Date(evidence.observedAtMs).toISOString(),
          expiresAt: new Date(evidence.expiresAtMs).toISOString(),
          priceImpactBps: evidence.priceImpactBps.toString(),
          executionCostUsdGAtomic: evidence.executionCostsUsdGAtomic.toString(),
          conditions: "Unsigned Pons v4 swap transaction. The participant wallet must approve the input token, simulate, sign and broadcast. No programme return or Treasury action is created.",
        });
      } catch {
        return json(503, { error: "LIVE_PONS_MARKET_SWAP_PREPARATION_UNAVAILABLE" });
      } finally { client.release(); }
    }

    // Authenticated, read-only Pons buy/sell market preview. This exposes both
    // sides of the live pool without preparing calldata, requesting approval,
    // sending a transaction, or changing participant/Treasury state.
    if (action === "market-preview") {
      if (typeof input.amountUsdGAtomic !== "string" || !/^\\d{1,78}$/.test(input.amountUsdGAtomic)) {
        return json(400, { error: "VALID_USDG_MARKET_PREVIEW_AMOUNT_REQUIRED" });
      }
      const amount = BigInt(input.amountUsdGAtomic);
      if (amount <= 0n || amount > MAX_CYCLE_PURCHASE_USDG_ATOMIC) {
        return json(400, { error: "MARKET_PREVIEW_AMOUNT_MUST_BE_WITHIN_100_USDG" });
      }
      if (!deps.provider || !deps.configuration) {
        return json(503, { error: "TRUSTED_PONS_MARKET_PROVIDER_NOT_CONFIGURED" });
      }
      const client = await deps.pool.connect();
      try {
        const traderResult = await client.query<{ wallet_address: string }>(
          "SELECT wallet_address FROM abc_private.traders WHERE auth_user_id=$1 AND status='ACTIVE'",
          [identity.id],
        );
        const trader = traderResult.rows[0];
        if (!trader) return json(404, { error: "ACTIVE_PARTICIPANT_NOT_FOUND" });
        const evidence = await deps.provider.readCycleEvidence(
          deps.configuration, amount, trader.wallet_address,
        );
        if (!evidenceIsTrusted(evidence, deps.configuration, amount, evidence.expectedAbcOutputAtomic, now)) {
          return json(503, { error: "LIVE_PONS_BUY_SELL_QUOTES_FAILED_VALIDATION" });
        }
        return json(200, {
          source: "PONS_FAMILY",
          readOnly: true,
          executable: false,
          chainId: evidence.chainId,
          poolId: evidence.poolId,
          observedAt: new Date(evidence.observedAtMs).toISOString(),
          expiresAt: new Date(evidence.expiresAtMs).toISOString(),
          buy: {
            inputUsdGAtomic: amount.toString(),
            expectedAbcOutputAtomic: evidence.expectedAbcOutputAtomic.toString(),
            minimumAbcOutputAtomic: evidence.minimumAbcOutputAtomic.toString(),
          },
          sell: {
            inputAbcAtomic: evidence.expectedAbcOutputAtomic.toString(),
            expectedUsdGOutputAtomic: evidence.expectedUsdGReturnAtomic.toString(),
            minimumUsdGOutputAtomic: evidence.minimumUsdGReturnAtomic.toString(),
          },
          priceImpactBps: evidence.priceImpactBps.toString(),
          executionCostUsdGAtomic: evidence.executionCostsUsdGAtomic.toString(),
          conditions: "Live read-only Pons quote simulation. No approvals, transaction, offer, reservation, or settlement is created.",
        });
      } catch {
        return json(503, { error: "LIVE_PONS_BUY_SELL_QUOTES_UNAVAILABLE" });
      } finally { client.release(); }
    }

    if (action === "prepare-purchase") {
      if (deps.purchaseEnabled !== true) return json(503, { error: "PARTICIPANT_PURCHASE_DISABLED" });
      if (deps.quoteEnabled !== true) return json(503,{error:"CYCLE_QUOTES_DISABLED"});
      if (!deps.provider || !deps.configuration) return json(503, { error: "TRUSTED_PONS_QUOTE_PROVIDER_UNAVAILABLE" });
      if (typeof input.amountUsdGAtomic !== "string" || !/^\d{1,78}$/.test(input.amountUsdGAtomic)) {
        return json(400, { error: "VALID_USDG_PURCHASE_AMOUNT_REQUIRED" });
      }
      const amount = BigInt(input.amountUsdGAtomic);
      if (amount <= 0n || amount > MAX_CYCLE_PURCHASE_USDG_ATOMIC) {
        return json(400, { error: "PURCHASE_AMOUNT_MUST_BE_WITHIN_100_USDG" });
      }
      const client = await deps.pool.connect();
      try {
        const traderResult = await client.query<{ id: string; wallet_address: string }>(
          "SELECT id,wallet_address FROM abc_private.traders WHERE auth_user_id=$1 AND status='ACTIVE'",
          [identity.id],
        );
        const trader = traderResult.rows[0];
        if (!trader) return json(404, { error: "ACTIVE_PARTICIPANT_NOT_FOUND" });
        const activeHold = await client.query<{ id: string; status: string }>(
          `SELECT id,status FROM abc_private.participant_cycles
            WHERE trader_id=$1 AND status IN ('PURCHASE_VERIFIED','HOLD_ELIGIBLE','RETURN_QUOTED')
            ORDER BY purchase_block_timestamp,id LIMIT 1`,
          [trader.id],
        );
        if (activeHold.rows[0]) {
          return json(409,{
            error:"ACTIVE_CYCLE_HOLD_MUST_RETURN_FIRST",
            activeCycleId:activeHold.rows[0].id,
            activeCycleStatus:activeHold.rows[0].status,
          });
        }
        const usage = await client.query<{ used: string }>(
          `SELECT COALESCE(sum(purchase_cost_usdg_atomic),0)::text AS used
             FROM abc_private.participant_cycles
            WHERE trader_id=$1 AND purchase_block_timestamp > clock_timestamp() - interval '24 hours'`,
          [trader.id],
        );
        const used = BigInt(usage.rows[0]?.used ?? "0");
        const remaining = MAX_ROLLING_24H_PURCHASE_USDG_ATOMIC > used
          ? MAX_ROLLING_24H_PURCHASE_USDG_ATOMIC - used : 0n;
        if (amount > remaining) {
          return json(409,{error:"ROLLING_24H_PURCHASE_LIMIT_EXCEEDED",remainingRolling24hUsdGAtomic:remaining.toString()});
        }
        const evidence = await deps.provider.readCycleEvidence(
          deps.configuration, amount, trader.wallet_address,
        );
        if (!evidenceIsTrusted(evidence,deps.configuration,amount,evidence.expectedAbcOutputAtomic,now)) {
          return json(503,{error:"LIVE_PONS_PURCHASE_QUOTE_UNTRUSTED"});
        }
        const deadlineSeconds = BigInt(Math.floor(now / 1_000) + 600);
        const transaction = encodeAbcPurchaseCalldata({
          amountInUsdGAtomic: amount,
          minimumAbcOutputAtomic: evidence.minimumAbcOutputAtomic,
          deadlineSeconds,
        });
        return json(200,{
          transaction,
          chainId: 4663,
          amountInUsdGAtomic: amount.toString(),
          remainingRolling24hUsdGAtomic: (remaining - amount).toString(),
          expectedAbcOutputAtomic: evidence.expectedAbcOutputAtomic.toString(),
          minimumAbcOutputAtomic: evidence.minimumAbcOutputAtomic.toString(),
          marketSellValueUsdGAtomic: evidence.expectedUsdGReturnAtomic.toString(),
          priceImpactBps: evidence.priceImpactBps.toString(),
          quoteEvidenceExpiresAt: new Date(evidence.expiresAtMs).toISOString(),
          deadlineSeconds: deadlineSeconds.toString(),
          tokenAddress: deps.configuration.tokenAddress,
          quoteAssetAddress: deps.configuration.quoteAssetAddress,
          permit2Address: market.permit2Address,
          routerAddress: market.universalRouterAddress,
        });
      } catch {
        return json(503,{error:"LIVE_PONS_PURCHASE_QUOTE_UNAVAILABLE"});
      } finally { client.release(); }
    }

    // Read-only purchase verification is deliberately independent of quote issuance.
    // It validates chain evidence but never creates a participant cycle or starts a hold.
    if (action === "verify-purchase") {
      if (typeof input.purchaseTxHash !== "string" || !TX.test(input.purchaseTxHash)) {
        return json(400, { error: "VALID_PURCHASE_TRANSACTION_HASH_REQUIRED" });
      }
      const client = await deps.pool.connect();
      try {
        const traderResult = await client.query<{ id: string; wallet_address: string }>(
          "SELECT id,wallet_address FROM abc_private.traders WHERE auth_user_id=$1 AND status='ACTIVE'",
          [identity.id],
        );
        const trader = traderResult.rows[0];
        if (!trader) return json(404, { error: "ACTIVE_PARTICIPANT_NOT_FOUND" });
        const verified = await deps.verifier.verifyParticipantPurchase({
          participantWallet: trader.wallet_address,
          purchaseTxHash: input.purchaseTxHash,
          maximumPurchaseCostUsdGAtomic: MAX_CYCLE_PURCHASE_USDG_ATOMIC,
        });
        return json(200, {
          verified: true,
          readOnly: true,
          cycleCreated: false,
          holdStarted: false,
          purchaseTxHash: verified.purchaseTxHash,
          purchaseBlockNumber: verified.purchaseBlockNumber.toString(),
          purchaseBlockTimestamp: new Date(verified.purchaseBlockTimestamp * 1_000).toISOString(),
          purchaseCostUsdGAtomic: verified.purchaseCostUsdGAtomic.toString(),
          abcAcquiredAtomic: verified.abcAcquiredAtomic.toString(),
          purchaseGasCostWei: verified.purchaseGasCostWei.toString(),
          purchaseExecutionCostUsdGAtomic: verified.purchaseExecutionCostUsdGAtomic.toString(),
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : "";
        if (/finalized|Pons|USDG|ABC|per-cycle limit|wrong chain|rolling_24h|RETURN_QUOTE_FINALITY_GRACE_ACTIVE/i.test(message)) {
          return json(409, { error: "PURCHASE_VERIFICATION_FAILED", reason: message });
        }
        // Return a bounded diagnostic category for infrastructure failures. Never
        // expose raw RPC/provider messages, request URLs, credentials, or headers.
        const diagnostic = /receipt not found/i.test(message) ? "TRANSACTION_RECEIPT_NOT_FOUND"
          : /finalized block|finality/i.test(message) ? "CHAIN_FINALITY_UNAVAILABLE"
          : /gas price|gas cost/i.test(message) ? "TRANSACTION_GAS_DATA_UNAVAILABLE"
          : /oracle|historical.*call|call.*historical|stale/i.test(message) ? "HISTORICAL_PRICE_FEED_UNAVAILABLE"
          : /fetch failed|timeout|timed out|ECONN|ENOTFOUND|network|socket|HTTP [45]\d\d/i.test(message) ? "CHAIN_RPC_REQUEST_FAILED"
          : /transaction.*unavailable|transaction.*incomplete/i.test(message) ? "TRANSACTION_DATA_UNAVAILABLE"
          : "CHAIN_VERIFICATION_INTERNAL_ERROR";
        console.error("[abc] read-only purchase verification failed", { diagnostic });
        return json(503, { error: "PURCHASE_VERIFICATION_UNAVAILABLE", diagnostic });
      } finally { client.release(); }
    }

    // Read-only rehearsal against an already-finalized purchase hash. It
    // deliberately bypasses purchase/quote enablement but never creates a
    // cycle, reserves funds, or prepares a transaction.
    if (action === "preview-purchase-return") {
      if (typeof input.purchaseTxHash !== "string" || !TX.test(input.purchaseTxHash)) {
        return json(400, { error: "VALID_PURCHASE_TRANSACTION_HASH_REQUIRED" });
      }
      if (typeof input.waitBand !== "string" || !BANDS.has(input.waitBand)) {
        return json(400, { error: "SELECT_ONE_OF_THE_FOUR_PAYOUT_WAIT_BANDS" });
      }
      const client = await deps.pool.connect();
      try {
        const traderResult = await client.query<{ id: string; wallet_address: string }>(
          "SELECT id,wallet_address FROM abc_private.traders WHERE auth_user_id=$1 AND status='ACTIVE'",
          [identity.id],
        );
        const trader = traderResult.rows[0];
        if (!trader) return json(404, { error: "ACTIVE_PARTICIPANT_NOT_FOUND" });
        const queueStatus = await client.query<{ status: string }>(
          `SELECT status FROM abc_private.queue_entries
            WHERE trader_id=$1 AND status IN ('QUEUED','WAITING','ANALYSIS','QUOTED')
            ORDER BY enqueued_at DESC,id DESC LIMIT 1`,
          [trader.id],
        );
        if (queueStatus.rows[0]?.status !== "ANALYSIS") {
          return json(409, {
            error: "RETURN_PREVIEW_NOT_AVAILABLE",
            reason: queueStatus.rows[0]?.status === "WAITING"
              ? "QUEUE_WAITING_PERIOD_NOT_COMPLETE"
              : "PARTICIPANT_NOT_IN_ANALYSIS",
          });
        }
        const verified = await deps.verifier.verifyParticipantPurchase({
          participantWallet: trader.wallet_address,
          purchaseTxHash: input.purchaseTxHash,
          maximumPurchaseCostUsdGAtomic: MAX_CYCLE_PURCHASE_USDG_ATOMIC,
        });
        const holdEligibleAt = verified.purchaseBlockTimestamp * 1_000 + MIN_DYNAMIC_WAIT_MS;
        if (now < holdEligibleAt) {
          return json(409, { error: "ONE_HOUR_ABC_HOLD_NOT_COMPLETE", holdEligibleAt: new Date(holdEligibleAt).toISOString() });
        }
        if (!deps.provider || !deps.configuration) return json(503, { error: "TRUSTED_PONS_MARKET_PROVIDER_NOT_CONFIGURED" });
        let evidence: TrustedCycleQuoteEvidence;
        try {
          evidence = await deps.provider.readCycleEvidence(
            deps.configuration, verified.purchaseCostUsdGAtomic, trader.wallet_address, verified.abcAcquiredAtomic,
          );
        } catch { return json(503, { error: "LIVE_PONS_MARKET_EVIDENCE_UNAVAILABLE" }); }
        if (!evidenceIsTrusted(evidence, deps.configuration, verified.purchaseCostUsdGAtomic, verified.abcAcquiredAtomic, now)) {
          return json(503, { error: "LIVE_PONS_MARKET_EVIDENCE_FAILED_VALIDATION" });
        }
        const treasury = await client.query<{
          buyback_available_usdg: string; buyback_committed_usdg: string; operations_retained_usdg: string;
        }>("SELECT buyback_available_usdg::text,buyback_committed_usdg::text,operations_retained_usdg::text FROM abc_private.treasury_state WHERE singleton=true");
        const reserves = treasury.rows[0];
        if (!reserves) return json(503, { error: "TREASURY_STATE_UNAVAILABLE" });
        const queue = await client.query<{ ahead: string; completed: string }>(
          `SELECT
             (SELECT count(*)::text FROM abc_private.participant_cycles
               WHERE status IN ('RETURN_QUOTED','PAYOUT_QUEUED','CANCEL_PENDING')) AS ahead,
             (SELECT count(*)::text FROM abc_private.participant_cycles
               WHERE status IN ('SETTLED','CANCELLED') AND settled_at > $1::timestamptz - interval '24 hours'
                 AND settled_at <= $1::timestamptz) AS completed`,
          [new Date(now)],
        );
        const availableReserve = BigInt(reserves.buyback_available_usdg);
        const accounted = availableReserve + BigInt(reserves.buyback_committed_usdg) + BigInt(reserves.operations_retained_usdg);
        const treasuryEvidenceConsistent = evidence.treasuryBalanceUsdGAtomic >= accounted;
        const band = WAIT_BANDS.find((item) => item.id === input.waitBand)!;
        const terms = calculateDynamicQuoteTerms({
          principalUsdGAtomic: verified.purchaseCostUsdGAtomic,
          executionCostsUsdGAtomic: evidence.executionCostsUsdGAtomic,
          availableBuybackReserveUsdGAtomic: availableReserve,
          selectedWaitMs: band.minimumWaitMs,
          selectedWaitBand: band.id,
          queuedAheadCount: Number(queue.rows[0]?.ahead ?? "0"),
          completedCyclesPerHour: Number(queue.rows[0]?.completed ?? "0") / 24,
        });
        if (terms.returnBps === null ||
            terms.additionalReturnUsdGAtomic === null || terms.totalPayoutUsdGAtomic === null ||
            terms.requiredBuybackReserveUsdGAtomic === null || terms.estimatedSettlementWaitMs === null ||
            (!terms.available && terms.reason !== "INSUFFICIENT_TREASURY_RESERVE")) {
          return json(409, { error: "RETURN_QUOTE_UNAVAILABLE", reason: terms.reason });
        }
        const previewAvailable = terms.available && treasuryEvidenceConsistent;
        const previewAvailabilityReason = !treasuryEvidenceConsistent
          ? "TREASURY_EVIDENCE_REQUIRES_RECONCILIATION"
          : terms.reason;
        return json(200, {
          status: "PREVIEW_ONLY", previewOnly: true, readOnly: true,
          available: previewAvailable,
          availabilityReason: previewAvailabilityReason,
          purchaseTxHash: verified.purchaseTxHash,
          purchaseCostUsdGAtomic: verified.purchaseCostUsdGAtomic.toString(),
          abcQuantityAtomic: verified.abcAcquiredAtomic.toString(),
          marketSellValueUsdGAtomic: evidence.expectedUsdGReturnAtomic.toString(),
          waitBand: band.label,
          estimatedSettlementWaitMs: terms.estimatedSettlementWaitMs,
          returnBps: terms.returnBps.toString(),
          additionalReturnUsdGAtomic: terms.additionalReturnUsdGAtomic.toString(),
          totalPayoutUsdGAtomic: terms.totalPayoutUsdGAtomic.toString(),
          executionCostReserveUsdGAtomic: evidence.executionCostsUsdGAtomic.toString(),
          requiredBuybackReserveUsdGAtomic: terms.requiredBuybackReserveUsdGAtomic.toString(),
          conditions: "Read-only estimate only. No participant cycle was created, no quote was issued and no Treasury funds were reserved.",
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : "";
        if (/finalized|Pons|USDG|ABC|per-cycle limit|wrong chain|rolling_24h/i.test(message)) {
          return json(409, { error: "PURCHASE_VERIFICATION_FAILED", reason: message });
        }
        return json(503, { error: "RETURN_QUOTE_PREVIEW_UNAVAILABLE" });
      } finally { client.release(); }
    }

    // Recording an already-finalized external PonsFamily USDG purchase is not a
    // programme-funded purchase. It is safe while direct programme purchases,
    // quote issuance and all execution controls remain disabled: verification
    // is read-only on-chain and the only write is the idempotent participant-cycle
    // record plus its hold-eligibility timestamp.
    if (action === "purchase" || action === "record-purchase") {
      if (action === "purchase" && deps.purchaseEnabled !== true) return json(503,{error:"PARTICIPANT_PURCHASE_DISABLED"});
      if (typeof input.purchaseTxHash !== "string" || !TX.test(input.purchaseTxHash)) {
        return json(400, { error: "VALID_PURCHASE_TRANSACTION_HASH_REQUIRED" });
      }
      const client = await deps.pool.connect();
      let open = false;
      try {
        const traderResult = await client.query<{ id: string; wallet_address: string }>(
          "SELECT id,wallet_address FROM abc_private.traders WHERE auth_user_id=$1 AND status='ACTIVE'",
          [identity.id],
        );
        const trader = traderResult.rows[0];
        if (!trader) return json(404, { error: "ACTIVE_PARTICIPANT_NOT_FOUND" });
        const verified = await deps.verifier.verifyParticipantPurchase({
          participantWallet: trader.wallet_address,
          purchaseTxHash: input.purchaseTxHash,
          maximumPurchaseCostUsdGAtomic: MAX_CYCLE_PURCHASE_USDG_ATOMIC,
        });

        await client.query("BEGIN ISOLATION LEVEL READ COMMITTED"); open = true;
        const lockedTrader = await client.query<{ id: string; wallet_address: string }>(
          `SELECT id,wallet_address FROM abc_private.traders
            WHERE id=$1 AND auth_user_id=$2 AND status='ACTIVE' FOR UPDATE`,
          [trader.id,identity.id],
        );
        if (!lockedTrader.rows[0] || lockedTrader.rows[0].wallet_address.toLowerCase() !== trader.wallet_address.toLowerCase()) {
          await client.query("ROLLBACK"); open = false;
          return json(404,{error:"ACTIVE_PARTICIPANT_NOT_FOUND"});
        }

        const existing = await client.query<{
          id: string; trader_id: string; status: string; hold_eligible_at: Date;
          purchase_cost_usdg_atomic: string; abc_acquired_atomic: string;
        }>(
          `SELECT id,trader_id,status,hold_eligible_at,
                  purchase_cost_usdg_atomic::text,abc_acquired_atomic::text
             FROM abc_private.participant_cycles WHERE purchase_tx_hash=$1`,
          [verified.purchaseTxHash],
        );
        if (existing.rows[0]) {
          const row = existing.rows[0];
          if (row.trader_id !== trader.id) {
            await client.query("ROLLBACK"); open = false;
            return json(409,{error:"PURCHASE_TRANSACTION_ALREADY_CLAIMED"});
          }
          await client.query("COMMIT"); open = false;
          return json(200,{
            cycleId:row.id,status:row.status,
            purchaseCostUsdGAtomic:row.purchase_cost_usdg_atomic,
            abcAcquiredAtomic:row.abc_acquired_atomic,
            holdEligibleAt:new Date(row.hold_eligible_at).toISOString(),
            minimumHoldMs:3_600_000,
          });
        }

        const activeHold = await client.query<{ id: string; status: string }>(
          `SELECT id,status FROM abc_private.participant_cycles
            WHERE trader_id=$1 AND status IN ('PURCHASE_VERIFIED','HOLD_ELIGIBLE','RETURN_QUOTED')
            ORDER BY purchase_block_timestamp,id LIMIT 1`,
          [trader.id],
        );
        if (activeHold.rows[0]) {
          await client.query("ROLLBACK"); open = false;
          return json(409,{
            error:"ACTIVE_CYCLE_HOLD_MUST_RETURN_FIRST",
            activeCycleId:activeHold.rows[0].id,
            activeCycleStatus:activeHold.rows[0].status,
          });
        }
        const usage = await client.query<{ used: string }>(
          `SELECT COALESCE(sum(purchase_cost_usdg_atomic),0)::text AS used
             FROM abc_private.participant_cycles
            WHERE trader_id=$1 AND purchase_block_timestamp > clock_timestamp() - interval '24 hours'`,
          [trader.id],
        );
        const used = BigInt(usage.rows[0]?.used ?? "0");
        const remaining = MAX_ROLLING_24H_PURCHASE_USDG_ATOMIC > used
          ? MAX_ROLLING_24H_PURCHASE_USDG_ATOMIC - used : 0n;
        if (verified.purchaseCostUsdGAtomic > remaining) {
          await client.query("ROLLBACK"); open = false;
          return json(409,{
            error:"ROLLING_24H_PURCHASE_LIMIT_EXCEEDED",
            remainingRolling24hUsdGAtomic:remaining.toString(),
          });
        }

        const inserted = await client.query<{ id: string }>(
          `INSERT INTO abc_private.participant_cycles (
             trader_id,wallet_address,status,purchase_tx_hash,purchase_block_number,purchase_block_timestamp,
             purchase_swap_log_index,purchase_abc_log_index,purchase_usdg_log_indices,
             purchase_cost_usdg_atomic,abc_acquired_atomic,purchase_gas_cost_wei,
             purchase_execution_cost_usdg_atomic,hold_eligible_at
           ) VALUES ($1,$2,'PURCHASE_VERIFIED',$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,
                     $5::timestamptz + interval '1 hour')
           ON CONFLICT (purchase_tx_hash) DO NOTHING RETURNING id`,
          [
            trader.id,trader.wallet_address.toLowerCase(),verified.purchaseTxHash,
            verified.purchaseBlockNumber.toString(),new Date(verified.purchaseBlockTimestamp*1000),
            verified.purchaseSwapLogIndex,verified.purchaseAbcLogIndex,verified.purchaseUsdGLogIndices,
            verified.purchaseCostUsdGAtomic.toString(),verified.abcAcquiredAtomic.toString(),
            verified.purchaseGasCostWei.toString(),verified.purchaseExecutionCostUsdGAtomic.toString(),
          ],
        );
        let cycleId = inserted.rows[0]?.id;
        if (!cycleId) {
          const conflict = await client.query<{ id: string; trader_id: string }>(
            "SELECT id,trader_id FROM abc_private.participant_cycles WHERE purchase_tx_hash=$1",
            [verified.purchaseTxHash],
          );
          if (conflict.rows[0]?.trader_id !== trader.id) {
            await client.query("ROLLBACK"); open = false;
            return json(409,{error:"PURCHASE_TRANSACTION_ALREADY_CLAIMED"});
          }
          cycleId = conflict.rows[0]?.id;
        }
        if (!cycleId) throw new Error("CYCLE_RECORD_FAILED");
        await client.query("COMMIT"); open = false;
        const eligibleAt = new Date(verified.purchaseBlockTimestamp*1000+3_600_000);
        return json(200,{
          cycleId,status:"PURCHASE_VERIFIED",
          purchaseCostUsdGAtomic:verified.purchaseCostUsdGAtomic.toString(),
          abcAcquiredAtomic:verified.abcAcquiredAtomic.toString(),
          holdEligibleAt:eligibleAt.toISOString(),minimumHoldMs:3_600_000,
          remainingRolling24hUsdGAtomic:(remaining-verified.purchaseCostUsdGAtomic).toString(),
        });
      } catch (error) {
        if(open){try{await client.query("ROLLBACK");}catch{/* preserve original */}}
        const message = error instanceof Error ? error.message : "";
        if (/finalized|Pons|USDG|ABC|per-cycle limit|wrong chain|rolling_24h|RETURN_QUOTE_FINALITY_GRACE_ACTIVE/i.test(message)) return json(409, { error: "PURCHASE_VERIFICATION_FAILED", reason: message });
        return json(503, { error: "PURCHASE_VERIFICATION_UNAVAILABLE" });
      } finally { client.release(); }
    }

    if (action === "prepare-return") {
      if (deps.returnEnabled !== true) return json(503,{error:"PARTICIPANT_RETURN_DISABLED"});
      if (typeof input.cycleId !== "string" || !UUID.test(input.cycleId)) {
        return json(400,{error:"VALID_CYCLE_ID_REQUIRED"});
      }
      const client = await deps.pool.connect();
      try {
        const result = await client.query<{
          id:string;status:string;wallet_address:string;abc_acquired_atomic:string;
          return_quote_expires_at:Date;
        }>(
          `SELECT c.id,c.status,lower(c.wallet_address) AS wallet_address,
                  c.abc_acquired_atomic::text,c.return_quote_expires_at
             FROM abc_private.participant_cycles c
             JOIN abc_private.traders t ON t.id=c.trader_id
            WHERE c.id=$1 AND t.auth_user_id=$2 AND t.status='ACTIVE'`,
          [input.cycleId,identity.id],
        );
        const cycle = result.rows[0];
        if (!cycle) return json(404,{error:"PARTICIPANT_CYCLE_NOT_FOUND"});
        if (cycle.status !== "RETURN_QUOTED" || !cycle.return_quote_expires_at) {
          return json(409,{error:"ACTIVE_RETURN_QUOTE_REQUIRED"});
        }
        if (new Date(cycle.return_quote_expires_at).getTime() <= now + 120_000) {
          return json(409,{error:"RETURN_QUOTE_TOO_CLOSE_TO_EXPIRY"});
        }
        const transaction = encodeAbcReturnTransferCalldata(BigInt(cycle.abc_acquired_atomic));
        return json(200,{
          transaction,chainId:4663,cycleId:cycle.id,
          abcQuantityAtomic:cycle.abc_acquired_atomic,
          centralWallet:market.centralWallet,tokenAddress:market.tokenAddress,
          quoteExpiresAt:new Date(cycle.return_quote_expires_at).toISOString(),
        });
      } catch {
        return json(503,{error:"ABC_RETURN_TRANSACTION_UNAVAILABLE"});
      } finally { client.release(); }
    }

    if (typeof input.cycleId !== "string" || !UUID.test(input.cycleId)) {
      return json(400, { error: "VALID_CYCLE_ID_REQUIRED" });
    }
    const lookup = await deps.pool.connect();
    let cycle: CycleRow | undefined;
    try {
      const result = await lookup.query<CycleRow>(
        `SELECT c.*,c.purchase_block_number::text,c.purchase_cost_usdg_atomic::text,
                c.abc_acquired_atomic::text,c.purchase_gas_cost_wei::text,
                c.purchase_execution_cost_usdg_atomic::text,
                c.estimated_settlement_wait_ms::text,c.return_block_number::text,
                c.quote_evidence->>'expectedUsdGReturnAtomic' AS market_sell_value_usdg_atomic,
                CASE WHEN c.payout_queue_entered_at IS NULL THEN NULL ELSE
                  (SELECT count(*)::int + 1 FROM abc_private.participant_cycles p
                    WHERE p.status IN ('PAYOUT_QUEUED','CANCEL_PENDING')
                      AND p.payout_queue_entered_at IS NOT NULL
                      AND (
                        CASE WHEN p.status='CANCEL_PENDING' THEN 0 ELSE 1 END
                          < CASE WHEN c.status='CANCEL_PENDING' THEN 0 ELSE 1 END
                        OR (
                          CASE WHEN p.status='CANCEL_PENDING' THEN 0 ELSE 1 END
                            = CASE WHEN c.status='CANCEL_PENDING' THEN 0 ELSE 1 END
                          AND (p.payout_queue_entered_at < c.payout_queue_entered_at
                            OR (p.payout_queue_entered_at = c.payout_queue_entered_at AND p.id < c.id))
                        )
                      )
                  ) END AS payout_queue_position
           FROM abc_private.participant_cycles c
           JOIN abc_private.traders t ON t.id=c.trader_id
          WHERE c.id=$1 AND t.auth_user_id=$2 AND t.status='ACTIVE'`,
        [input.cycleId, identity.id],
      );
      cycle = result.rows[0];
    } finally { lookup.release(); }
    if (!cycle) return json(404, { error: "CYCLE_NOT_FOUND" });

    if (action === "status") {
      const remaining = Math.max(0, new Date(cycle.hold_eligible_at).getTime() - now);
      const principalOnly = cycle.status === "CANCEL_PENDING" || cycle.status === "CANCELLED";
      let estimatedPayoutAt = cycle.estimated_payout_at
        ? new Date(cycle.estimated_payout_at).toISOString() : null;
      if (cycle.status === "PAYOUT_QUEUED" || cycle.status === "CANCEL_PENDING") {
        const queueClient = await deps.pool.connect();
        try {
          const throughput = await queueClient.query<{ completed: string }>(
            `SELECT count(*)::text AS completed FROM abc_private.participant_cycles
              WHERE status IN ('SETTLED','CANCELLED')
                AND settled_at > clock_timestamp() - interval '24 hours'`,
          );
          const completed = Number(throughput.rows[0]?.completed ?? "0");
          const ratePerHour = completed / 24;
          const position = Number(cycle.payout_queue_position ?? 0);
          if (ratePerHour > 0 && position > 0 && cycle.payout_queue_entered_at) {
            const queueDelayMs = Math.ceil(position / ratePerHour * 60 * 60 * 1_000);
            const selectedMinimumMs = principalOnly ? 0 : Number(cycle.estimated_settlement_wait_ms ?? 0);
            const enteredAt = new Date(cycle.payout_queue_entered_at).getTime();
            estimatedPayoutAt = new Date(Math.max(enteredAt + selectedMinimumMs, now + queueDelayMs)).toISOString();
          } else if (principalOnly || position > 1) {
            estimatedPayoutAt = null;
          }
        } finally { queueClient.release(); }
      }
      const currentEstimatedWaitMs = !principalOnly && estimatedPayoutAt && cycle.payout_queue_entered_at
        ? Math.max(0, new Date(estimatedPayoutAt).getTime() - new Date(cycle.payout_queue_entered_at).getTime())
        : cycle.estimated_settlement_wait_ms;
      return json(200, {
        cycleId: cycle.id, status: cycle.status,
        holdEligibleAt: new Date(cycle.hold_eligible_at).toISOString(),
        holdRemainingMs: remaining,
        selectedWaitBand: principalOnly ? null : cycle.selected_wait_band,
        estimatedSettlementWaitMs: principalOnly ? null : currentEstimatedWaitMs,
        returnBps: principalOnly ? 0 : cycle.return_bps,
        additionalReturnUsdGAtomic: principalOnly ? "0" : cycle.additional_return_usdg_atomic,
        totalPayoutUsdGAtomic: cycle.total_payout_usdg_atomic,
        marketSellValueUsdGAtomic: principalOnly ? null : cycle.market_sell_value_usdg_atomic,
        quoteExpiresAt: principalOnly ? null : cycle.return_quote_expires_at,
        abcQuantityAtomic: cycle.abc_acquired_atomic,
        payoutQueueEnteredAt: cycle.payout_queue_entered_at,
        estimatedPayoutAt,
        payoutQueuePosition: cycle.payout_queue_position,
        returnTxHash: cycle.return_tx_hash,
        principalOnly,
      });
    }

    // Read-only quote rehearsal. This path deliberately does not reserve Treasury
    // funds, mutate cycle state, create a quote, or enable return execution.
    if (action === "preview-quote") {
      if (cycle.status !== "PURCHASE_VERIFIED" && cycle.status !== "HOLD_ELIGIBLE") {
        return json(409, { error: "CYCLE_NOT_READY_FOR_RETURN_QUOTE_PREVIEW" });
      }
      const queueClient = await deps.pool.connect();
      let queueStatus: { rows: Array<{ status: string }> };
      try {
        queueStatus = await queueClient.query<{ status: string }>(
          `SELECT status FROM abc_private.queue_entries
            WHERE trader_id=$1 AND status IN ('QUEUED','WAITING','ANALYSIS','QUOTED')
            ORDER BY enqueued_at DESC,id DESC LIMIT 1`,
          [cycle.trader_id],
        );
      } finally { queueClient.release(); }
      if (queueStatus.rows[0]?.status !== "ANALYSIS") {
        return json(409, {
          error: "RETURN_PREVIEW_NOT_AVAILABLE",
          reason: queueStatus.rows[0]?.status === "WAITING"
            ? "QUEUE_WAITING_PERIOD_NOT_COMPLETE"
            : "PARTICIPANT_NOT_IN_ANALYSIS",
        });
      }
      if (now < new Date(cycle.hold_eligible_at).getTime()) {
        return json(409, { error: "ONE_HOUR_ABC_HOLD_NOT_COMPLETE", holdEligibleAt: new Date(cycle.hold_eligible_at).toISOString() });
      }
      if (typeof input.waitBand !== "string" || !BANDS.has(input.waitBand)) {
        return json(400, { error: "SELECT_ONE_OF_THE_FOUR_PAYOUT_WAIT_BANDS" });
      }
      if (!deps.provider || !deps.configuration) return json(503, { error: "TRUSTED_PONS_MARKET_PROVIDER_NOT_CONFIGURED" });
      let evidence: TrustedCycleQuoteEvidence;
      try {
        evidence = await deps.provider.readCycleEvidence(
          deps.configuration, BigInt(cycle.purchase_cost_usdg_atomic), cycle.wallet_address,
          BigInt(cycle.abc_acquired_atomic),
        );
      } catch { return json(503, { error: "LIVE_PONS_MARKET_EVIDENCE_UNAVAILABLE" }); }
      if (!evidenceIsTrusted(evidence, deps.configuration, BigInt(cycle.purchase_cost_usdg_atomic), BigInt(cycle.abc_acquired_atomic), now)) {
        return json(503, { error: "LIVE_PONS_MARKET_EVIDENCE_FAILED_VALIDATION" });
      }

      const client = await deps.pool.connect();
      try {
        const treasury = await client.query<{
          buyback_available_usdg: string; buyback_committed_usdg: string; operations_retained_usdg: string;
        }>("SELECT buyback_available_usdg::text,buyback_committed_usdg::text,operations_retained_usdg::text FROM abc_private.treasury_state WHERE singleton=true");
        const reserves = treasury.rows[0];
        if (!reserves) return json(503, { error: "TREASURY_STATE_UNAVAILABLE" });
        const queue = await client.query<{ ahead: string; completed: string }>(
          `SELECT
             (SELECT count(*)::text FROM abc_private.participant_cycles
               WHERE status IN ('RETURN_QUOTED','PAYOUT_QUEUED','CANCEL_PENDING')) AS ahead,
             (SELECT count(*)::text FROM abc_private.participant_cycles
               WHERE status IN ('SETTLED','CANCELLED') AND settled_at > $1::timestamptz - interval '24 hours'
                 AND settled_at <= $1::timestamptz) AS completed`,
          [new Date(now)],
        );
        const queuedAheadCount = Number(queue.rows[0]?.ahead ?? "0");
        const completedLast24h = Number(queue.rows[0]?.completed ?? "0");
        const band = WAIT_BANDS.find((item) => item.id === input.waitBand)!;
        const availableReserve = BigInt(reserves.buyback_available_usdg);
        const accounted = availableReserve + BigInt(reserves.buyback_committed_usdg) + BigInt(reserves.operations_retained_usdg);
        const treasuryEvidenceConsistent = evidence.treasuryBalanceUsdGAtomic >= accounted;
        const terms = calculateDynamicQuoteTerms({
          principalUsdGAtomic: BigInt(cycle.purchase_cost_usdg_atomic),
          executionCostsUsdGAtomic: evidence.executionCostsUsdGAtomic,
          availableBuybackReserveUsdGAtomic: availableReserve,
          selectedWaitMs: band.minimumWaitMs,
          selectedWaitBand: band.id,
          queuedAheadCount,
          completedCyclesPerHour: completedLast24h / 24,
        });
        if (terms.returnBps === null ||
            terms.additionalReturnUsdGAtomic === null || terms.totalPayoutUsdGAtomic === null ||
            terms.requiredBuybackReserveUsdGAtomic === null || terms.estimatedSettlementWaitMs === null ||
            (!terms.available && terms.reason !== "INSUFFICIENT_TREASURY_RESERVE")) {
          return json(409, { error: "RETURN_QUOTE_UNAVAILABLE", reason: terms.reason });
        }
        const previewAvailable = terms.available && treasuryEvidenceConsistent;
        const previewAvailabilityReason = !treasuryEvidenceConsistent
          ? "TREASURY_EVIDENCE_REQUIRES_RECONCILIATION"
          : terms.reason;
        return json(200, {
          cycleId: cycle.id,
          status: "PREVIEW_ONLY",
          previewOnly: true,
          available: previewAvailable,
          availabilityReason: previewAvailabilityReason,
          waitBand: band.label,
          estimatedSettlementWaitMs: terms.estimatedSettlementWaitMs,
          returnBps: terms.returnBps.toString(),
          additionalReturnUsdGAtomic: terms.additionalReturnUsdGAtomic.toString(),
          totalPayoutUsdGAtomic: terms.totalPayoutUsdGAtomic.toString(),
          marketSellValueUsdGAtomic: evidence.expectedUsdGReturnAtomic.toString(),
          abcQuantityAtomic: cycle.abc_acquired_atomic,
          executionCostReserveUsdGAtomic: evidence.executionCostsUsdGAtomic.toString(),
          requiredBuybackReserveUsdGAtomic: terms.requiredBuybackReserveUsdGAtomic.toString(),
          conditions: "Read-only estimate only. No quote was issued and no Treasury funds were reserved. A live offer requires separate enablement and fresh verification.",
        });
      } catch {
        return json(503, { error: "RETURN_QUOTE_PREVIEW_UNAVAILABLE" });
      } finally { client.release(); }
    }

    if (action === "quote") {
      if (deps.quoteEnabled !== true) return json(503, { error: "CYCLE_QUOTE_ISSUANCE_DISABLED" });
      if (cycle.status === "RETURN_QUOTED" && cycle.return_quote_expires_at &&
          new Date(cycle.return_quote_expires_at).getTime() > now) {
        if (cycle.selected_wait_band !== input.waitBand) return json(409, { error: "ACTIVE_CYCLE_QUOTE_ALREADY_EXISTS" });
        return json(200, {
          cycleId: cycle.id, status: "RETURN_QUOTED",
          waitBand: WAIT_BANDS.find((band) => band.id === cycle.selected_wait_band)?.label,
          estimatedSettlementWaitMs: cycle.estimated_settlement_wait_ms,
          returnBps: cycle.return_bps?.toString(),
          additionalReturnUsdGAtomic: cycle.additional_return_usdg_atomic,
          totalPayoutUsdGAtomic: cycle.total_payout_usdg_atomic,
          marketSellValueUsdGAtomic: cycle.market_sell_value_usdg_atomic,
          abcQuantityAtomic: cycle.abc_acquired_atomic,
          quoteExpiresAt: new Date(cycle.return_quote_expires_at).toISOString(),
          conditions: "Existing reserved offer. Payout queue begins only after the exact ABC return is finalized.",
        });
      }
      if (cycle.status !== "PURCHASE_VERIFIED" && cycle.status !== "HOLD_ELIGIBLE" && !(cycle.status === "RETURN_QUOTED" && cycle.return_quote_expires_at && new Date(cycle.return_quote_expires_at).getTime() <= now)) {
        return json(409, { error: "CYCLE_NOT_READY_FOR_RETURN_QUOTE" });
      }
      if (now < new Date(cycle.hold_eligible_at).getTime()) {
        return json(409, { error: "ONE_HOUR_ABC_HOLD_NOT_COMPLETE", holdEligibleAt: new Date(cycle.hold_eligible_at).toISOString() });
      }
      if (typeof input.waitBand !== "string" || !BANDS.has(input.waitBand)) {
        return json(400, { error: "SELECT_ONE_OF_THE_FOUR_PAYOUT_WAIT_BANDS" });
      }
      if (!deps.provider || !deps.configuration) return json(503, { error: "TRUSTED_PONS_MARKET_PROVIDER_NOT_CONFIGURED" });
      let evidence: TrustedCycleQuoteEvidence;
      try {
        evidence = await deps.provider.readCycleEvidence(
          deps.configuration, BigInt(cycle.purchase_cost_usdg_atomic), cycle.wallet_address,
          BigInt(cycle.abc_acquired_atomic),
        );
      } catch { return json(503, { error: "LIVE_PONS_MARKET_EVIDENCE_UNAVAILABLE" }); }
      if (!evidenceIsTrusted(evidence, deps.configuration, BigInt(cycle.purchase_cost_usdg_atomic), BigInt(cycle.abc_acquired_atomic), now)) {
        return json(503, { error: "LIVE_PONS_MARKET_EVIDENCE_FAILED_VALIDATION" });
      }

      const client = await deps.pool.connect();
      let open = false;
      try {
        await client.query("BEGIN ISOLATION LEVEL READ COMMITTED"); open = true;
        const trader = await client.query<{ id: string }>(
          "SELECT id FROM abc_private.traders WHERE auth_user_id=$1 AND wallet_address=$2 AND status='ACTIVE' FOR UPDATE",
          [identity.id, cycle.wallet_address],
        );
        if (!trader.rows[0]) throw new Error("PARTICIPANT_NOT_ACTIVE");
        const treasury = await client.query<{
          buyback_available_usdg: string; buyback_committed_usdg: string; operations_retained_usdg: string;
        }>("SELECT buyback_available_usdg::text,buyback_committed_usdg::text,operations_retained_usdg::text FROM abc_private.treasury_state WHERE singleton=true FOR UPDATE");
        const reserves = treasury.rows[0];
        if (!reserves) throw new Error("TREASURY_STATE_UNAVAILABLE");
        const lockedCycle = await client.query<CycleRow>(
          "SELECT * FROM abc_private.participant_cycles WHERE id=$1 AND trader_id=$2 FOR UPDATE",
          [cycle.id, trader.rows[0].id],
        );
        const current = lockedCycle.rows[0];
        if (current?.status === "RETURN_QUOTED") {
          throw new Error("RETURN_QUOTE_FINALITY_GRACE_ACTIVE");
        }
        if (!current || (current.status !== "PURCHASE_VERIFIED" && current.status !== "HOLD_ELIGIBLE")) {
          throw new Error("CYCLE_STATE_CHANGED");
        }
        const clock = await client.query<{ now_at: Date }>("SELECT clock_timestamp() AS now_at");
        const dbNow = clock.rows[0]?.now_at;
        if (!(dbNow instanceof Date) || dbNow.getTime() < new Date(current.hold_eligible_at).getTime()) {
          throw new Error("ONE_HOUR_ABC_HOLD_NOT_COMPLETE");
        }
        const refreshedTreasury = await client.query<{
          buyback_available_usdg: string; buyback_committed_usdg: string; operations_retained_usdg: string;
        }>("SELECT buyback_available_usdg::text,buyback_committed_usdg::text,operations_retained_usdg::text FROM abc_private.treasury_state WHERE singleton=true");
        const currentReserves = refreshedTreasury.rows[0];
        if (!currentReserves) throw new Error("TREASURY_STATE_UNAVAILABLE_AFTER_RESERVATION_CLEANUP");

        const queue = await client.query<{ ahead: string; completed: string }>(
          `SELECT
             (SELECT count(*)::text FROM abc_private.participant_cycles
               WHERE status IN ('RETURN_QUOTED','PAYOUT_QUEUED','CANCEL_PENDING')) AS ahead,
             (SELECT count(*)::text FROM abc_private.participant_cycles
               WHERE status IN ('SETTLED','CANCELLED') AND settled_at > $1::timestamptz - interval '24 hours'
                 AND settled_at <= $1::timestamptz) AS completed`,
          [dbNow],
        );
        const queuedAheadCount = Number(queue.rows[0]?.ahead ?? "0");
        const completedLast24h = Number(queue.rows[0]?.completed ?? "0");
        const band = WAIT_BANDS.find((item) => item.id === input.waitBand)!;
        const availableReserve = BigInt(currentReserves.buyback_available_usdg);
        const onchainBalance = evidence.treasuryBalanceUsdGAtomic;
        const accounted = availableReserve + BigInt(currentReserves.buyback_committed_usdg) + BigInt(currentReserves.operations_retained_usdg);
        if (onchainBalance < accounted) throw new Error("ONCHAIN_TREASURY_BALANCE_BELOW_ACCOUNTED_LEDGER");
        const terms = calculateDynamicQuoteTerms({
          principalUsdGAtomic: BigInt(current.purchase_cost_usdg_atomic),
          executionCostsUsdGAtomic: evidence.executionCostsUsdGAtomic,
          availableBuybackReserveUsdGAtomic: availableReserve,
          selectedWaitMs: band.minimumWaitMs,
          selectedWaitBand: band.id,
          queuedAheadCount,
          completedCyclesPerHour: completedLast24h / 24,
        });
        if (!terms.available || terms.returnBps === null ||
            terms.additionalReturnUsdGAtomic === null || terms.totalPayoutUsdGAtomic === null ||
            terms.requiredBuybackReserveUsdGAtomic === null ||
            terms.estimatedSettlementWaitMs === null) {
          throw new Error(terms.reason);
        }
        const reserve = terms.requiredBuybackReserveUsdGAtomic;
        const reserveUpdate = await client.query(
          `UPDATE abc_private.treasury_state
              SET buyback_available_usdg=buyback_available_usdg-$1,
                  buyback_committed_usdg=buyback_committed_usdg+$1,
                  updated_at=clock_timestamp()
            WHERE singleton=true AND buyback_available_usdg >= $1 RETURNING singleton`,
          [reserve.toString()],
        );
        if (reserveUpdate.rowCount !== 1) throw new Error("INSUFFICIENT_VERIFIED_BUYBACK_RESERVE");
        const expiresAt = new Date(dbNow.getTime() + 15 * 60 * 1_000);
        const quoteUpdate = await client.query(
          `UPDATE abc_private.participant_cycles
              SET status='RETURN_QUOTED',selected_wait_band=$2,
                  estimated_settlement_wait_ms=$3,return_bps=$4,
                  additional_return_usdg_atomic=$5,total_payout_usdg_atomic=$6,
                  execution_cost_reserve_usdg_atomic=$7,reserved_usdg_atomic=$8,
                  quote_evidence=$9::jsonb,return_quote_expires_at=$10,
                  updated_at=clock_timestamp()
            WHERE id=$1 AND status IN ('PURCHASE_VERIFIED','HOLD_ELIGIBLE')
            RETURNING id`,
          [current.id,band.id,terms.estimatedSettlementWaitMs,Number(terms.returnBps),
           terms.additionalReturnUsdGAtomic.toString(),terms.totalPayoutUsdGAtomic.toString(),
           evidence.executionCostsUsdGAtomic.toString(),reserve.toString(),
           JSON.stringify(evidenceForStorage(evidence)),expiresAt],
        );
        if (quoteUpdate.rowCount !== 1) throw new Error("CYCLE_QUOTE_STATE_CHANGED");
        const journalId = randomUUID();
        await client.query(
          `INSERT INTO abc_private.treasury_ledger(journal_id,account,delta_usdg_atomic,event_type,reference_id,idempotency_key)
           VALUES ($1,'BUYBACK_AVAILABLE',$2,'QUOTE_RESERVATION',$3,$4),
                  ($1,'BUYBACK_COMMITTED',$5,'QUOTE_RESERVATION',$3,$6)`,
          [journalId,(-reserve).toString(),current.id,`cycle-reserve:${current.id}:${journalId}:available`,
           reserve.toString(),`cycle-reserve:${current.id}:${journalId}:committed`],
        );
        await client.query("COMMIT"); open=false;
        return json(200,{
          cycleId:current.id,status:"RETURN_QUOTED",waitBand:band.label,
          estimatedSettlementWaitMs:terms.estimatedSettlementWaitMs,
          returnBps:terms.returnBps.toString(),
          additionalReturnUsdGAtomic:terms.additionalReturnUsdGAtomic.toString(),
          totalPayoutUsdGAtomic:terms.totalPayoutUsdGAtomic.toString(),
          marketSellValueUsdGAtomic:evidence.expectedUsdGReturnAtomic.toString(),
          abcQuantityAtomic:current.abc_acquired_atomic,
          quoteExpiresAt:expiresAt.toISOString(),
          conditions:"Conditional offer. Payout queue begins only after the exact ABC return is finalized.",
        });
      } catch(error) {
        if(open){try{await client.query("ROLLBACK");}catch{/* keep original */}}
        const reason=error instanceof Error?error.message:"";
        if (/INSUFFICIENT|BELOW_ACCOUNTED|QUEUE_ESTIMATE|WAIT_EXCEEDS|EXCEEDS_SELECTED|CYCLE_STATE|HOLD_NOT_COMPLETE/.test(reason)) {
          return json(409,{error:"RETURN_QUOTE_UNAVAILABLE",reason});
        }
        return json(503,{error:"RETURN_QUOTE_SERVICE_UNAVAILABLE"});
      } finally {client.release();}
    }

    if (action === "cancel") {
      if (cycle.status === "CANCEL_PENDING") {
        return json(200, {
          cycleId: cycle.id, status: "CANCEL_PENDING",
          principalOnlyPayoutUsdGAtomic: cycle.purchase_cost_usdg_atomic,
          payoutQueuePosition: cycle.payout_queue_position ?? null,
          estimatedPayoutAt: cycle.estimated_payout_at ? new Date(cycle.estimated_payout_at).toISOString() : null,
          message: "Cancellation is already recorded as a priority principal-only payout.",
        });
      }
      if (cycle.status !== "PAYOUT_QUEUED") return json(409, { error: "CYCLE_NOT_ELIGIBLE_FOR_CANCELLATION" });
      const client = await deps.pool.connect();
      let open = false;
      try {
        await client.query("BEGIN ISOLATION LEVEL READ COMMITTED"); open = true;
        const trader = await client.query<{ id: string }>(
          "SELECT id FROM abc_private.traders WHERE auth_user_id=$1 AND wallet_address=$2 AND status='ACTIVE' FOR UPDATE",
          [identity.id, cycle.wallet_address],
        );
        if (!trader.rows[0]) throw new Error("PARTICIPANT_NOT_ACTIVE");
        const treasury = await client.query("SELECT singleton FROM abc_private.treasury_state WHERE singleton=true FOR UPDATE");
        if (!treasury.rows[0]) throw new Error("TREASURY_STATE_UNAVAILABLE");
        const locked = await client.query<CycleRow>(
          "SELECT * FROM abc_private.participant_cycles WHERE id=$1 AND trader_id=$2 FOR UPDATE",
          [cycle.id, trader.rows[0].id],
        );
        const current = locked.rows[0];
        if (current?.status === "CANCEL_PENDING") {
          await client.query("COMMIT"); open = false;
          return json(200, { cycleId: current.id, status: "CANCEL_PENDING",
            principalOnlyPayoutUsdGAtomic: current.purchase_cost_usdg_atomic,
            payoutQueuePosition: current.payout_queue_position ?? null,
            estimatedPayoutAt: current.estimated_payout_at ? new Date(current.estimated_payout_at).toISOString() : null });
        }
        if (!current || current.status !== "PAYOUT_QUEUED" ||
            !current.reserved_usdg_atomic || !current.execution_cost_reserve_usdg_atomic) {
          throw new Error("CYCLE_NOT_ELIGIBLE_FOR_CANCELLATION");
        }
        const execution = await client.query(
          `SELECT id FROM abc_private.execution_journal
            WHERE idempotency_key LIKE $1
              AND status IN ('RESERVED','SUBMITTED')
            FOR UPDATE`,
          [`abc-payout:${current.id}:%`],
        );
        if (execution.rows.length) throw new Error("CYCLE_PAYOUT_ALREADY_IN_PROGRESS");
        const principal = BigInt(current.purchase_cost_usdg_atomic);
        const oldReserve = BigInt(current.reserved_usdg_atomic);
        const newReserve = principal + BigInt(current.execution_cost_reserve_usdg_atomic);
        if (newReserve > oldReserve) throw new Error("CANCELLATION_RESERVE_INVARIANT_FAILED");
        const releasedPremium = oldReserve - newReserve;
        const clock = await client.query<{ now_at: Date }>("SELECT clock_timestamp() AS now_at");
        const dbNow = clock.rows[0]?.now_at;
        if (!(dbNow instanceof Date)) throw new Error("DATABASE_CLOCK_UNAVAILABLE");
        const queueMetrics = await client.query<{ ahead: string; completed: string }>(
          `SELECT
             (SELECT count(*)::text FROM abc_private.participant_cycles WHERE status='CANCEL_PENDING') AS ahead,
             (SELECT count(*)::text FROM abc_private.participant_cycles
               WHERE status IN ('SETTLED','CANCELLED')
                 AND settled_at > clock_timestamp() - interval '24 hours') AS completed`,
        );
        const cancellationsAhead = Number(queueMetrics.rows[0]?.ahead ?? "0");
        const completedLast24h = Number(queueMetrics.rows[0]?.completed ?? "0");
        const throughputPerHour = completedLast24h / 24;
        const estimatedPrincipalPayoutAt = throughputPerHour > 0
          ? new Date(dbNow.getTime() + Math.ceil((cancellationsAhead + 1) / throughputPerHour * 60 * 60 * 1_000))
          : null;
        if (releasedPremium > 0n) {
          const updated = await client.query(
            `UPDATE abc_private.treasury_state
                SET buyback_available_usdg=buyback_available_usdg+$1,
                    buyback_committed_usdg=buyback_committed_usdg-$1,
                    updated_at=clock_timestamp()
              WHERE singleton=true AND buyback_committed_usdg >= $1 RETURNING singleton`,
            [releasedPremium.toString()],
          );
          if (updated.rowCount !== 1) throw new Error("CANCELLATION_PREMIUM_RELEASE_FAILED");
          const journalId = randomUUID();
          await client.query(
            `INSERT INTO abc_private.treasury_ledger(journal_id,account,delta_usdg_atomic,event_type,reference_id,idempotency_key)
             VALUES ($1,'BUYBACK_AVAILABLE',$2,'RESERVATION_RELEASE',$3,$4),
                    ($1,'BUYBACK_COMMITTED',$5,'RESERVATION_RELEASE',$3,$6)`,
            [journalId,releasedPremium.toString(),current.id,`cycle-cancel:${current.id}:${journalId}:available`,
             (-releasedPremium).toString(),`cycle-cancel:${current.id}:${journalId}:committed`],
          );
        }
        const updatedCycle = await client.query(
          `UPDATE abc_private.participant_cycles
              SET status='CANCEL_PENDING',additional_return_usdg_atomic=0,
                  total_payout_usdg_atomic=$2,reserved_usdg_atomic=$3,
                  cancel_requested_at=$4,payout_queue_entered_at=$5,
                  estimated_payout_at=$6,updated_at=clock_timestamp()
            WHERE id=$1 AND status='PAYOUT_QUEUED' RETURNING id`,
          [current.id,principal.toString(),newReserve.toString(),dbNow,dbNow,estimatedPrincipalPayoutAt],
        );
        if (updatedCycle.rowCount !== 1) throw new Error("CYCLE_CANCELLATION_STATE_CHANGED");
        await client.query("COMMIT"); open = false;
        return json(200,{
          cycleId:current.id,status:"CANCEL_PENDING",
          principalOnlyPayoutUsdGAtomic:principal.toString(),
          payoutQueuePosition:cancellationsAhead + 1,
          estimatedPayoutAt:estimatedPrincipalPayoutAt?.toISOString() ?? null,
          message:"Cancellation recorded as a priority principal-only payout ahead of profit-bearing cycles. Processing time depends on verified treasury throughput.",
        });
      } catch(error) {
        if(open){try{await client.query("ROLLBACK");}catch{/* keep original */}}
        const reason=error instanceof Error?error.message:"";
        if(/NOT_ELIGIBLE|STATE_CHANGED|INVARIANT|ALREADY_IN_PROGRESS/.test(reason)) return json(409,{error:reason});
        return json(503,{error:"CYCLE_CANCELLATION_UNAVAILABLE"});
      } finally {client.release();}
    }

    if (action === "return") {
      if (deps.returnEnabled !== true) return json(503,{error:"PARTICIPANT_RETURN_DISABLED"});
      if (typeof input.returnTxHash !== "string" || !TX.test(input.returnTxHash)) {
        return json(400,{error:"VALID_ABC_RETURN_TRANSACTION_HASH_REQUIRED"});
      }
      if (cycle.status === "PAYOUT_QUEUED" && cycle.return_tx_hash?.toLowerCase() === input.returnTxHash.toLowerCase()) {
        return json(200, {
          cycleId: cycle.id, status: "PAYOUT_QUEUED",
          payoutQueueEnteredAt: cycle.payout_queue_entered_at ? new Date(cycle.payout_queue_entered_at).toISOString() : null,
          payoutQueuePosition: cycle.payout_queue_position ?? null,
          estimatedPayoutAt: cycle.estimated_payout_at ? new Date(cycle.estimated_payout_at).toISOString() : null,
          waitBand: cycle.selected_wait_band, returnBps: cycle.return_bps,
          totalPayoutUsdGAtomic: cycle.total_payout_usdg_atomic,
          message: "This ABC return was already verified and queued.",
        });
      }
      if (cycle.status !== "RETURN_QUOTED" || !cycle.return_quote_expires_at ||
          new Date(cycle.return_quote_expires_at).getTime() + 30 * 60_000 <= now) {
        return json(409,{error:"ACTIVE_RETURN_QUOTE_REQUIRED"});
      }
      let returned;
      try {
        returned = await deps.verifier.verifyParticipantReturn({
          participantWallet:cycle.wallet_address,purchaseTxHash:cycle.purchase_tx_hash,
          purchaseBlockNumber:BigInt(cycle.purchase_block_number),
          purchaseBlockTimestamp:Math.floor(new Date(cycle.purchase_block_timestamp).getTime()/1000),
          abcQuantityAtomic:BigInt(cycle.abc_acquired_atomic),
          returnQuoteExpiresAtMs:new Date(cycle.return_quote_expires_at).getTime(),
          returnTxHash:input.returnTxHash,
        });
      } catch(error) {
        const reason=error instanceof Error?error.message:"";
        return json(409,{error:"ABC_RETURN_VERIFICATION_FAILED",reason});
      }
      const client=await deps.pool.connect();
      let open=false;
      try {
        await client.query("BEGIN ISOLATION LEVEL READ COMMITTED");open=true;
        const trader=await client.query<{id:string}>(
          "SELECT id FROM abc_private.traders WHERE auth_user_id=$1 AND wallet_address=$2 AND status='ACTIVE' FOR UPDATE",
          [identity.id,cycle.wallet_address],
        );
        if(!trader.rows[0]) throw new Error("PARTICIPANT_NOT_ACTIVE");
        const treasury=await client.query("SELECT singleton FROM abc_private.treasury_state WHERE singleton=true FOR UPDATE");
        if(!treasury.rows[0]) throw new Error("TREASURY_STATE_UNAVAILABLE");
        const locked=await client.query<CycleRow>(
          "SELECT * FROM abc_private.participant_cycles WHERE id=$1 AND trader_id=$2 FOR UPDATE",
          [cycle.id,trader.rows[0].id],
        );
        const current=locked.rows[0];
        if(!current || current.status!=="RETURN_QUOTED" || !current.return_quote_expires_at) {
          throw new Error("ACTIVE_RETURN_QUOTE_REQUIRED");
        }
        const clock=await client.query<{now_at:Date}>("SELECT clock_timestamp() AS now_at");
        const dbNow=clock.rows[0]?.now_at;
        if(!(dbNow instanceof Date)) throw new Error("DATABASE_CLOCK_UNAVAILABLE");
        if(new Date(current.return_quote_expires_at).getTime() + 30 * 60_000 <= dbNow.getTime()) {
          throw new Error("ACTIVE_RETURN_QUOTE_REQUIRED");
        }
        const queueAt=dbNow;
        const estimate=Number(current.estimated_settlement_wait_ms);
        const updated=await client.query(
          `UPDATE abc_private.participant_cycles
              SET status='PAYOUT_QUEUED',return_tx_hash=$2,return_log_index=$3,
                  abc_returned_atomic=$4,return_block_number=$5,return_block_timestamp=$6,
                  return_gas_cost_wei=$7,return_execution_cost_usdg_atomic=$8,
                  payout_queue_entered_at=$9::timestamptz,
                  estimated_payout_at=$9::timestamptz + ($10::bigint * interval '1 millisecond'),
                  updated_at=clock_timestamp()
            WHERE id=$1 AND status='RETURN_QUOTED' RETURNING id`,
          [current.id,returned.returnTxHash,returned.returnLogIndex,returned.abcReturnedAtomic.toString(),
           returned.returnBlockNumber.toString(),new Date(returned.returnBlockTimestamp*1000),
           returned.returnGasCostWei.toString(),returned.returnExecutionCostUsdGAtomic.toString(),
           queueAt,estimate],
        );
        if(updated.rowCount!==1) throw new Error("CYCLE_RETURN_STATE_CHANGED");
        const positionResult = await client.query<{ position: number }>(
          `SELECT count(*)::int + 1 AS position
             FROM abc_private.participant_cycles
            WHERE status IN ('PAYOUT_QUEUED','CANCEL_PENDING')
              AND (payout_queue_entered_at < $1 OR
                   (payout_queue_entered_at = $1 AND id < $2))`,
          [queueAt,current.id],
        );
        const payoutQueuePosition = Number(positionResult.rows[0]?.position ?? 1);
        await client.query("COMMIT");open=false;
        return json(200,{
          cycleId:current.id,status:"PAYOUT_QUEUED",
          payoutQueueEnteredAt:queueAt.toISOString(),
          payoutQueuePosition,
          estimatedPayoutAt:new Date(queueAt.getTime()+estimate).toISOString(),
          waitBand:current.selected_wait_band,
          returnBps:current.return_bps,
          totalPayoutUsdGAtomic:current.total_payout_usdg_atomic,
          message:"Your ABC return is finalized. The payout wait now begins.",
        });
      }catch(error){
        if(open){try{await client.query("ROLLBACK");}catch{/* keep original */}}
        const reason=error instanceof Error?error.message:"";
        if(/ACTIVE_RETURN_QUOTE|STATE_CHANGED/.test(reason)) return json(409,{error:reason});
        return json(503,{error:"ABC_RETURN_QUEUE_ENROLLMENT_FAILED"});
      }finally{client.release();}
    }

    return json(400,{error:"UNKNOWN_CYCLE_ACTION"});
  };
}
