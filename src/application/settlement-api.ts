import { randomUUID } from "node:crypto";
import type { AccessTokenVerifier } from "./participant-api.js";
import type { SqlPool } from "./quote-issuer.js";
import { accrueReferralReward, accrueParticipantCycleReferralReward } from "./referral-accounting.js";
import { reconcileSubmittedExecutions } from "./execution-reconciliation-worker.js";
import type { RpcTransport } from "./pons-v4-readonly-provider.js";
import { ABC_PONS_V4_MARKET } from "./abc-pons-v4-market.js";
import type { createSettlementVerifier } from "./settlement-verifier.js";

type SettlementVerifier = ReturnType<typeof createSettlementVerifier>;

interface OwnedQuoteRow {
  trader_id: string;
  wallet_address: string;
  quote_id: string;
  queue_entry_id: string;
  quote_status: string;
  purchase_cost_usdg_atomic: string;
  buyback_amount_usdg_atomic: string;
  abc_quantity_atomic: string;
  issued_at: Date;
  expires_at: Date;
  reservation_status: string;
}
interface IntentRow {
  id: string;
  quote_id: string;
  trader_id: string;
  participant_wallet: string;
  participant_buy_tx_hash: string;
  participant_buy_swap_log_index: number;
  participant_buy_abc_log_index: number;
  participant_buy_usdg_log_indices: number[];
  participant_transfer_tx_hash: string;
  participant_transfer_log_index: number;
  actual_purchase_cost_usdg_atomic: string;
  actual_abc_acquired_atomic: string;
  actual_abc_transferred_atomic: string;
  participant_buy_gas_cost_wei: string;
  participant_transfer_gas_cost_wei: string;
  participant_buy_execution_cost_usdg_atomic: string;
  participant_transfer_execution_cost_usdg_atomic: string;
  participant_buy_block_number: string;
  participant_transfer_block_number: string;
  status: string;
}
interface SettlementRow {
  id: string;
  transaction_hash: string;
  realized_return_usdg_atomic: string;
  realized_return_bps: number;
}
interface SettlementApiDependencies {
  pool: SqlPool;
  verifyAccessToken: AccessTokenVerifier;
  verifier: SettlementVerifier | null;
  rpc?: RpcTransport | null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const TX_HASH = /^0x[0-9a-f]{64}$/i;

interface ExpectedCyclePayoutEvidence {
  cycleId: string;
  participantWallet: string;
  amountUsdGAtomic: bigint;
  tokenAddress: string;
}

function encodeExpectedUsdGTransfer(recipient: string, amount: bigint): string {
  if (!/^0x[0-9a-f]{40}$/i.test(recipient) ||
      amount <= 0n || amount >= (1n << 256n)) {
    throw new Error("INVALID_EXPECTED_CYCLE_PAYOUT_TERMS");
  }
  return "0xa9059cbb" +
    recipient.slice(2).toLowerCase().padStart(64, "0") +
    amount.toString(16).padStart(64, "0");
}

async function executionReceiptEvidenceAllowsSettlement(
  pool: SqlPool,
  transactionHash: string,
  rpc?: RpcTransport | null,
  requireJournal = false,
  expectedCycle?: ExpectedCyclePayoutEvidence,
): Promise<boolean> {
  const expectedData = expectedCycle
    ? encodeExpectedUsdGTransfer(expectedCycle.participantWallet, expectedCycle.amountUsdGAtomic)
    : null;
  const readEvidence = async () => {
    const client = await pool.connect();
    try {
      if (expectedCycle && expectedData) {
        const result = await client.query<{ journaled: boolean; verified: boolean }>(
          `WITH matching_journal AS (
             SELECT j.id
               FROM abc_private.execution_journal j
              WHERE lower(j.transaction_hash)=lower($1)
                AND j.status='SUBMITTED'
                AND j.idempotency_key LIKE 'abc-payout:' || $2 || ':%'
                AND j.request_payload IS NOT NULL
                AND j.request_payload->>'idempotencyKey'=j.idempotency_key
                AND j.request_payload->>'chainId'='4663'
                AND lower(j.request_payload->>'to')=lower($3)
                AND lower(j.request_payload->>'data')=lower($4)
                AND j.request_payload->>'valueWei'='0'
                AND j.request_payload->>'amountUsdGAtomic'=$5
           )
           SELECT
             EXISTS(SELECT 1 FROM matching_journal) AS journaled,
             EXISTS(
               SELECT 1
                 FROM abc_private.execution_receipt_reconciliations r
                 JOIN matching_journal j ON j.id=r.execution_journal_id
                WHERE lower(r.transaction_hash)=lower($1)
                  AND r.receipt_evidence->>'status'='FINALIZED_SUCCESS'
                  AND lower(r.receipt_evidence->>'transactionHash')=lower($1)
             ) AS verified`,
          [
            transactionHash, expectedCycle.cycleId, expectedCycle.tokenAddress,
            expectedData, expectedCycle.amountUsdGAtomic.toString(),
          ],
        );
        return result.rows[0];
      }
      const result = await client.query<{ journaled: boolean; verified: boolean }>(
        `SELECT
           EXISTS (
             SELECT 1 FROM abc_private.execution_journal j
              WHERE lower(j.transaction_hash) = lower($1)
           ) AS journaled,
           EXISTS (
             SELECT 1
               FROM abc_private.execution_receipt_reconciliations r
               JOIN abc_private.execution_journal j ON j.id = r.execution_journal_id
              WHERE lower(r.transaction_hash) = lower($1)
                AND lower(j.transaction_hash) = lower($1)
                AND j.status = 'SUBMITTED'
                AND r.receipt_evidence->>'status' = 'FINALIZED_SUCCESS'
                AND lower(r.receipt_evidence->>'transactionHash') = lower($1)
           ) AS verified`,
        [transactionHash],
      );
      return result.rows[0];
    } finally { client.release(); }
  };

  const row = await readEvidence();
  // Legacy manual settlements may rely on independent receipt verification.
  // Participant-cycle payouts must be bound to their own immutable OKX request
  // payload, not merely any journal entry with the same transaction hash.
  if (row?.journaled !== true) return !requireJournal;
  if (row.verified === true) return true;
  if (rpc) {
    await reconcileSubmittedExecutions(pool, rpc, 1, transactionHash);
    const refreshed = await readEvidence();
    return refreshed?.verified === true;
  }
  return false;
}
const json = (status: number, body: Record<string, unknown>) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });

async function getOwnedQuote(pool: SqlPool, userId: string, quoteId: string): Promise<OwnedQuoteRow | null> {
  const client = await pool.connect();
  try {
    const result = await client.query<OwnedQuoteRow>(
      `SELECT t.id AS trader_id, t.wallet_address,
              q.id AS quote_id, q.queue_entry_id, q.status AS quote_status,
              q.purchase_cost_usdg_atomic::text, q.buyback_amount_usdg_atomic::text,
              q.abc_quantity_atomic::text, q.issued_at, q.expires_at,
              qr.status AS reservation_status
         FROM abc_private.traders t
         JOIN abc_private.quotes q ON q.trader_id = t.id
         JOIN abc_private.quote_reservations qr ON qr.quote_id = q.id
        WHERE t.auth_user_id = $1 AND t.status = 'ACTIVE' AND q.id = $2`,
      [userId, quoteId],
    );
    return result.rows[0] ?? null;
  } finally { client.release(); }
}
async function getIntent(pool: SqlPool, quoteId: string): Promise<IntentRow | null> {
  const client = await pool.connect();
  try {
    const result = await client.query<IntentRow>(
      `SELECT id, quote_id, trader_id, participant_wallet,
              participant_buy_tx_hash, participant_buy_swap_log_index,
              participant_buy_abc_log_index, participant_buy_usdg_log_indices,
              participant_transfer_tx_hash, participant_transfer_log_index,
              actual_purchase_cost_usdg_atomic::text, actual_abc_acquired_atomic::text,
              actual_abc_transferred_atomic::text, participant_buy_gas_cost_wei::text,
              participant_transfer_gas_cost_wei::text,
              participant_buy_execution_cost_usdg_atomic::text,
              participant_transfer_execution_cost_usdg_atomic::text,
              participant_buy_block_number::text, participant_transfer_block_number::text,
              status
         FROM abc_private.settlement_intents
        WHERE quote_id = $1`,
      [quoteId],
    );
    return result.rows[0] ?? null;
  } finally { client.release(); }
}
async function recordParticipantLegs(
  pool: SqlPool, quote: OwnedQuoteRow, legs: Awaited<ReturnType<SettlementVerifier["verifyParticipantLegs"]>>,
): Promise<{ intentId: string; status: string }> {
  const client = await pool.connect();
  let open = false;
  try {
    await client.query("BEGIN ISOLATION LEVEL READ COMMITTED"); open = true;
    const locked = await client.query<{
      status: string; expires_at: Date; reservation_status: string;
    }>(
      `SELECT q.status, q.expires_at, qr.status AS reservation_status
         FROM abc_private.quotes q
         JOIN abc_private.quote_reservations qr ON qr.quote_id = q.id
        WHERE q.id = $1 AND q.trader_id = $2
        FOR UPDATE OF q, qr`,
      [quote.quote_id, quote.trader_id],
    );
    const state = locked.rows[0];
    if (!state) throw new Error("QUOTE_NOT_FOUND");
    if (state.status === "ACCEPTED") {
      const existing = await client.query<IntentRow>(
        "SELECT id,participant_buy_tx_hash,participant_transfer_tx_hash,status FROM abc_private.settlement_intents WHERE quote_id=$1 FOR UPDATE",
        [quote.quote_id],
      );
      const row = existing.rows[0];
      if (row && row.participant_buy_tx_hash === legs.buyTxHash && row.participant_transfer_tx_hash === legs.transferTxHash) {
        await client.query("COMMIT"); open = false;
        return { intentId: row.id, status: row.status };
      }
      throw new Error("QUOTE_ALREADY_ACCEPTED_WITH_DIFFERENT_TRANSACTION_HASHES");
    }
    if (state.status !== "ISSUED" || state.reservation_status !== "ACTIVE" ||
        new Date(state.expires_at).getTime() !== new Date(quote.expires_at).getTime()) {
      throw new Error("QUOTE_NOT_ACTIVE_OR_EXPIRED");
    }
    const inserted = await client.query<{ id: string }>(
      `INSERT INTO abc_private.settlement_intents (
         quote_id,trader_id,participant_wallet,
         participant_buy_tx_hash,participant_buy_swap_log_index,
         participant_buy_abc_log_index,participant_buy_usdg_log_indices,
         participant_transfer_tx_hash,participant_transfer_log_index,
         actual_purchase_cost_usdg_atomic,actual_abc_acquired_atomic,actual_abc_transferred_atomic,
         participant_buy_gas_cost_wei,participant_transfer_gas_cost_wei,
         participant_buy_execution_cost_usdg_atomic,participant_transfer_execution_cost_usdg_atomic,
         participant_buy_block_number,participant_transfer_block_number,
         participant_buy_block_timestamp,participant_transfer_block_timestamp
       ) VALUES (
         $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20
       ) RETURNING id`,
      [
        quote.quote_id, quote.trader_id, quote.wallet_address.toLowerCase(),
        legs.buyTxHash, legs.buySwapLogIndex, legs.buyAbcLogIndex, legs.buyUsdGLogIndices,
        legs.transferTxHash, legs.transferLogIndex,
        legs.actualPurchaseCostUsdGAtomic.toString(), legs.actualAbcAcquiredAtomic.toString(),
        legs.actualAbcTransferredAtomic.toString(), legs.buyGasCostWei.toString(),
        legs.transferGasCostWei.toString(), legs.buyExecutionCostUsdGAtomic.toString(),
        legs.transferExecutionCostUsdGAtomic.toString(), legs.buyBlockNumber.toString(),
        legs.transferBlockNumber.toString(), new Date(legs.buyBlockTimestamp * 1000),
        new Date(legs.transferBlockTimestamp * 1000),
      ],
    );
    const intent = inserted.rows[0];
    if (!intent) throw new Error("SETTLEMENT_INTENT_INSERT_FAILED");
    const accepted = await client.query(
      "UPDATE abc_private.quotes SET status='ACCEPTED' WHERE id=$1 AND trader_id=$2 AND status='ISSUED'",
      [quote.quote_id, quote.trader_id],
    );
    if (accepted.rowCount !== 1) throw new Error("QUOTE_ACCEPTANCE_STATE_CHANGED");
    await client.query("COMMIT"); open = false;
    return { intentId: intent.id, status: "AWAITING_TREASURY_PAYOUT" };
  } catch (error) {
    if (open) { try { await client.query("ROLLBACK"); } catch { /* preserve original error */ } }
    throw error;
  } finally { client.release(); }
}
async function finalizeSettlement(
  pool: SqlPool,
  quote: OwnedQuoteRow,
  intent: IntentRow,
  payout: Awaited<ReturnType<SettlementVerifier["verifyTreasuryPayout"]>>,
): Promise<{ settlementId: string; realizedReturnUsdGAtomic: bigint; realizedReturnBps: number }> {
  const actualExecutionCosts = BigInt(intent.participant_buy_execution_cost_usdg_atomic) +
    BigInt(intent.participant_transfer_execution_cost_usdg_atomic) + payout.payoutExecutionCostUsdGAtomic;
  const realizedReturn = payout.payoutAmountUsdGAtomic -
    BigInt(intent.actual_purchase_cost_usdg_atomic) - actualExecutionCosts;
  const realizedBpsBig = realizedReturn * 10_000n / BigInt(intent.actual_purchase_cost_usdg_atomic);
  const realizedReturnBps = Number(realizedBpsBig);
  if (!Number.isSafeInteger(realizedReturnBps) || realizedReturnBps < -2_147_483_648 || realizedReturnBps > 2_147_483_647) {
    throw new Error("REALIZED_RETURN_BPS_OUT_OF_RANGE");
  }
  const client = await pool.connect();
  let open = false;
  try {
    await client.query("BEGIN ISOLATION LEVEL READ COMMITTED"); open = true;
    const locked = await client.query<{
      quote_status: string; intent_status: string; reservation_status: string;
      buyback_amount_usdg_atomic: string; buyback_committed_usdg: string;
      queue_entry_id: string; trader_id: string;
    }>(
      `SELECT q.status AS quote_status, q.buyback_amount_usdg_atomic::text,
              q.queue_entry_id, q.trader_id,
              si.status AS intent_status, qr.status AS reservation_status,
              ts.buyback_committed_usdg::text
         FROM abc_private.quotes q
         JOIN abc_private.settlement_intents si ON si.quote_id=q.id
         JOIN abc_private.quote_reservations qr ON qr.quote_id=q.id
         CROSS JOIN abc_private.treasury_state ts
        WHERE q.id=$1 AND q.trader_id=$2 AND ts.singleton=true
        FOR UPDATE OF q, si, qr, ts`,
      [quote.quote_id, quote.trader_id],
    );
    const state = locked.rows[0];
    if (!state) throw new Error("SETTLEMENT_STATE_NOT_FOUND");
    if (state.quote_status === "SETTLED") {
      const existing = await client.query<SettlementRow>(
        "SELECT id,transaction_hash,realized_return_usdg_atomic::text,realized_return_bps FROM abc_private.settlements WHERE quote_id=$1 AND trader_id=$2",
        [quote.quote_id, quote.trader_id],
      );
      const row = existing.rows[0];
      if (row && row.transaction_hash.toLowerCase() === payout.payoutTxHash.toLowerCase()) {
        await client.query("COMMIT"); open = false;
        return { settlementId: row.id, realizedReturnUsdGAtomic: BigInt(row.realized_return_usdg_atomic), realizedReturnBps: row.realized_return_bps };
      }
      throw new Error("QUOTE_ALREADY_SETTLED_WITH_DIFFERENT_PAYOUT_HASH");
    }
    if (state.quote_status !== "ACCEPTED" || state.intent_status !== "AWAITING_TREASURY_PAYOUT" ||
        state.reservation_status !== "ACTIVE" ||
        BigInt(state.buyback_amount_usdg_atomic) !== payout.payoutAmountUsdGAtomic) {
      throw new Error("SETTLEMENT_STATE_OR_PAYOUT_AMOUNT_MISMATCH");
    }
    const settlement = await client.query<{ id: string }>(
      `INSERT INTO abc_private.settlements (
         settlement_intent_id,quote_id,trader_id,transaction_hash,log_index,
         project_paid_usdg_atomic,project_received_abc_atomic,finalized,
         participant_buy_tx_hash,participant_buy_swap_log_index,participant_buy_abc_log_index,
         participant_buy_usdg_log_indices,participant_transfer_tx_hash,participant_transfer_log_index,
         actual_purchase_cost_usdg_atomic,actual_execution_costs_usdg_atomic,
         realized_return_usdg_atomic,realized_return_bps,
         participant_buy_block_number,participant_transfer_block_number,payout_block_number
       ) VALUES (
         $1,$2,$3,$4,$5,$6,$7,true,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20
       ) RETURNING id`,
      [
        intent.id, quote.quote_id, quote.trader_id, payout.payoutTxHash, payout.payoutLogIndex,
        payout.payoutAmountUsdGAtomic.toString(), intent.actual_abc_transferred_atomic,
        intent.participant_buy_tx_hash, intent.participant_buy_swap_log_index,
        intent.participant_buy_abc_log_index, intent.participant_buy_usdg_log_indices,
        intent.participant_transfer_tx_hash, intent.participant_transfer_log_index,
        intent.actual_purchase_cost_usdg_atomic, actualExecutionCosts.toString(),
        realizedReturn.toString(), realizedReturnBps,
        intent.participant_buy_block_number, intent.participant_transfer_block_number,
        payout.payoutBlockNumber.toString(),
      ],
    );
    const settlementId = settlement.rows[0]?.id;
    if (!settlementId) throw new Error("FINAL_SETTLEMENT_INSERT_FAILED");
    const intentUpdate = await client.query(
      "UPDATE abc_private.settlement_intents SET status='SETTLED',updated_at=clock_timestamp() WHERE id=$1 AND status='AWAITING_TREASURY_PAYOUT'",
      [intent.id],
    );
    const quoteUpdate = await client.query(
      "UPDATE abc_private.quotes SET status='SETTLED' WHERE id=$1 AND status='ACCEPTED'",
      [quote.quote_id],
    );
    const reservationUpdate = await client.query(
      "UPDATE abc_private.quote_reservations SET status='CONSUMED',resolved_at=clock_timestamp() WHERE quote_id=$1 AND status='ACTIVE'",
      [quote.quote_id],
    );
    if (intentUpdate.rowCount !== 1 || quoteUpdate.rowCount !== 1 || reservationUpdate.rowCount !== 1) {
      throw new Error("Settlement finalization lost a state transition");
    }
    const treasury = await client.query(
      `UPDATE abc_private.treasury_state
          SET buyback_committed_usdg=buyback_committed_usdg-$1,
              buyback_spent_usdg=buyback_spent_usdg+$1,
              updated_at=clock_timestamp()
        WHERE singleton=true AND buyback_committed_usdg >= $1
        RETURNING singleton`,
      [payout.payoutAmountUsdGAtomic.toString()],
    );
    if (treasury.rowCount !== 1) throw new Error("Committed treasury reserve cannot cover finalized payout");
    const journalId = randomUUID();
    await client.query(
      `INSERT INTO abc_private.treasury_ledger
         (journal_id,account,delta_usdg_atomic,event_type,reference_id,idempotency_key)
       VALUES
         ($1,'BUYBACK_COMMITTED',$2,'BUYBACK_SETTLEMENT',$3,$4),
         ($1,'BUYBACK_SPENT',$5,'BUYBACK_SETTLEMENT',$3,$6)`,
      [
        journalId, (-payout.payoutAmountUsdGAtomic).toString(), settlementId,
        `settlement:${settlementId}:BUYBACK_COMMITTED`,
        payout.payoutAmountUsdGAtomic.toString(),
        `settlement:${settlementId}:BUYBACK_SPENT`,
      ],
    );
    const queue = await client.query(
      "UPDATE abc_private.queue_entries SET status='COMPLETED',completed_at=clock_timestamp() WHERE id=$1 AND trader_id=$2 AND status='QUOTED'",
      [state.queue_entry_id, state.trader_id],
    );
    if (queue.rowCount !== 1) throw new Error("Queue completion state changed during settlement");
    await client.query("COMMIT"); open = false;
    return { settlementId, realizedReturnUsdGAtomic: realizedReturn, realizedReturnBps };
  } catch (error) {
    if (open) { try { await client.query("ROLLBACK"); } catch { /* preserve original error */ } }
    throw error;
  } finally { client.release(); }
}

export function createParticipantSettlementHandler(dependencies: SettlementApiDependencies) {
  return async function handleParticipantSettlement(request: Request): Promise<Response> {
    if (request.method !== "POST") return json(405, { error: "METHOD_NOT_ALLOWED" });
    const authorization = request.headers.get("authorization") ?? "";
    const token = authorization.match(/^Bearer\s+(.+)$/i)?.[1];
    if (!token) return json(401, { error: "AUTHENTICATION_REQUIRED" });
    let auth: Awaited<ReturnType<AccessTokenVerifier>>;
    try { auth = await dependencies.verifyAccessToken(token); }
    catch { return json(401, { error: "INVALID_SESSION" }); }
    if (!auth?.id) return json(401, { error: "INVALID_SESSION" });
    if (!dependencies.verifier) return json(503, { error: "SETTLEMENT_VERIFIER_NOT_CONFIGURED" });

    let body: Record<string, unknown>;
    try {
      const parsed = await request.json();
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return json(400, { error: "INVALID_REQUEST_BODY" });
      body = parsed as Record<string, unknown>;
    } catch { return json(400, { error: "INVALID_JSON" }); }
    const quoteId = typeof body.quoteId === "string" ? body.quoteId : "";
    const buyTxHash = typeof body.participantBuyTxHash === "string" ? body.participantBuyTxHash : "";
    const transferTxHash = typeof body.participantTransferTxHash === "string" ? body.participantTransferTxHash : "";
    const payoutTxHash = typeof body.treasuryPayoutTxHash === "string" ? body.treasuryPayoutTxHash : "";
    if (!UUID.test(quoteId)) return json(400, { error: "INVALID_QUOTE_ID" });

    try {
      const quote = await getOwnedQuote(dependencies.pool, auth.id, quoteId);
      if (!quote) return json(404, { error: "OWNED_QUOTE_NOT_FOUND" });
      if (payoutTxHash) {
        if (!TX_HASH.test(payoutTxHash) || buyTxHash || transferTxHash) return json(400, { error: "INVALID_PAYOUT_REQUEST" });
        const intent = await getIntent(dependencies.pool, quoteId);
        if (!intent || intent.participant_wallet.toLowerCase() !== quote.wallet_address.toLowerCase()) {
          return json(409, { error: "VERIFIED_PARTICIPANT_LEGS_REQUIRED" });
        }
        if (quote.quote_status === "SETTLED") {
          const client = await dependencies.pool.connect();
          try {
            const saved = await client.query<SettlementRow>(
              "SELECT id,transaction_hash,realized_return_usdg_atomic::text,realized_return_bps FROM abc_private.settlements WHERE quote_id=$1 AND trader_id=$2",
              [quoteId, quote.trader_id],
            );
            const row = saved.rows[0];
            if (!row || row.transaction_hash.toLowerCase() !== payoutTxHash.toLowerCase()) {
              return json(409, { error: "QUOTE_ALREADY_SETTLED_WITH_DIFFERENT_PAYOUT_HASH" });
            }
            let referral = { accrued: false, rewardId: null as string | null, rewardUsdGAtomic: 0n };
            try { referral = await accrueReferralReward(dependencies.pool, row.id); } catch { /* retry on next idempotent call */ }
            return json(200, {
              status: "SETTLED", settlementId: row.id,
              realizedReturnUsdGAtomic: row.realized_return_usdg_atomic,
              realizedReturnBps: String(row.realized_return_bps),
              referralReward: { accrued: referral.accrued, rewardId: referral.rewardId, rewardUsdGAtomic: referral.rewardUsdGAtomic.toString() },
            });
          } finally { client.release(); }
        }
        if (quote.quote_status !== "ACCEPTED" || intent.status !== "AWAITING_TREASURY_PAYOUT") {
          return json(409, { error: "QUOTE_NOT_AWAITING_TREASURY_PAYOUT" });
        }
        if (!await executionReceiptEvidenceAllowsSettlement(dependencies.pool, payoutTxHash, dependencies.rpc)) {
          return json(409, { error: "FINALIZED_EXECUTION_RECEIPT_EVIDENCE_REQUIRED" });
        }
      const payout = await dependencies.verifier.verifyTreasuryPayout({
          participantWallet: quote.wallet_address,
          minimumBlockNumber: BigInt(intent.participant_transfer_block_number),
          participantTransferTxHash: intent.participant_transfer_tx_hash,
          buybackAmountUsdGAtomic: BigInt(quote.buyback_amount_usdg_atomic),
          payoutTxHash,
        });
        const finalized = await finalizeSettlement(dependencies.pool, quote, intent, payout);
        let referral = { accrued: false, rewardId: null as string | null, rewardUsdGAtomic: 0n };
        try { referral = await accrueReferralReward(dependencies.pool, finalized.settlementId); } catch { /* retry on next idempotent call */ }
        return json(200, {
          status: "SETTLED", settlementId: finalized.settlementId,
          realizedReturnUsdGAtomic: finalized.realizedReturnUsdGAtomic.toString(),
          realizedReturnBps: String(finalized.realizedReturnBps),
          referralReward: { accrued: referral.accrued, rewardId: referral.rewardId, rewardUsdGAtomic: referral.rewardUsdGAtomic.toString() },
        });
      }

      if (!TX_HASH.test(buyTxHash) || !TX_HASH.test(transferTxHash)) return json(400, { error: "PARTICIPANT_BUY_AND_TRANSFER_HASHES_REQUIRED" });
      if (quote.quote_status === "ACCEPTED") {
        const existing = await getIntent(dependencies.pool, quoteId);
        if (existing && existing.participant_buy_tx_hash.toLowerCase() === buyTxHash.toLowerCase() &&
            existing.participant_transfer_tx_hash.toLowerCase() === transferTxHash.toLowerCase()) {
          return json(200, { status: existing.status, settlementIntentId: existing.id });
        }
        return json(409, { error: "QUOTE_ALREADY_ACCEPTED_WITH_DIFFERENT_TRANSACTION_HASHES" });
      }
      if (quote.quote_status !== "ISSUED" || quote.reservation_status !== "ACTIVE") {
        return json(409, { error: "QUOTE_NOT_ACTIVE_OR_EXPIRED" });
      }
      const legs = await dependencies.verifier.verifyParticipantLegs({
        participantWallet: quote.wallet_address,
        quoteIssuedAtMs: new Date(quote.issued_at).getTime(),
        quoteExpiresAtMs: new Date(quote.expires_at).getTime(),
        quotePurchaseCostUsdGAtomic: BigInt(quote.purchase_cost_usdg_atomic),
        quoteAbcQuantityAtomic: BigInt(quote.abc_quantity_atomic),
        buyTxHash, transferTxHash,
      });
      const recorded = await recordParticipantLegs(dependencies.pool, quote, legs);
      return json(200, {
        status: recorded.status, settlementIntentId: recorded.intentId,
        actualPurchaseCostUsdGAtomic: legs.actualPurchaseCostUsdGAtomic.toString(),
        actualAbcAcquiredAtomic: legs.actualAbcAcquiredAtomic.toString(),
        actualAbcTransferredAtomic: legs.actualAbcTransferredAtomic.toString(),
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : "SETTLEMENT_VERIFICATION_FAILED";
      const conflict = /QUOTE_|SETTLEMENT_|not finalized|outside the issued quote|outside the quote window|exactly the quoted|not sent by|did not receive|not prove|outside the quoted/i.test(message);
      return json(conflict ? 409 : 503, { error: "SETTLEMENT_VERIFICATION_FAILED", detail: message });
    }
  };
}


interface TreasuryOperatorIdentity {
  id: string;
  walletAddress: string;
}
interface TreasuryOperatorDependencies {
  pool: SqlPool;
  verifier: SettlementVerifier | null;
  rpc?: RpcTransport | null;
  verifyIdentity: (accessToken: string) => Promise<TreasuryOperatorIdentity | null>;
}
interface PendingOperatorSettlementRow {
  quote_id: string;
  participant_wallet: string;
  purchase_cost_usdg_atomic: string;
  buyback_amount_usdg_atomic: string;
  abc_quantity_atomic: string;
  participant_buy_tx_hash: string;
  participant_transfer_tx_hash: string;
  participant_transfer_block_number: string;
  actual_abc_transferred_atomic: string;
  issued_at: Date;
  is_cycle?: boolean;
  cycle_status?: string | null;
}
async function getOperatorQuote(pool: SqlPool, quoteId: string): Promise<OwnedQuoteRow | null> {
  const client = await pool.connect();
  try {
    const result = await client.query<OwnedQuoteRow>(
      `SELECT t.id AS trader_id, t.wallet_address,
              q.id AS quote_id, q.queue_entry_id, q.status AS quote_status,
              q.purchase_cost_usdg_atomic::text, q.buyback_amount_usdg_atomic::text,
              q.abc_quantity_atomic::text, q.issued_at, q.expires_at,
              qr.status AS reservation_status
         FROM abc_private.traders t
         JOIN abc_private.quotes q ON q.trader_id = t.id
         JOIN abc_private.quote_reservations qr ON qr.quote_id = q.id
        WHERE q.id = $1`,
      [quoteId],
    );
    return result.rows[0] ?? null;
  } finally { client.release(); }
}

export interface OperatorCycleRow {
  id: string; trader_id: string; wallet_address: string; status: string;
  purchase_cost_usdg_atomic: string; total_payout_usdg_atomic: string;
  abc_acquired_atomic: string; abc_returned_atomic: string;
  return_tx_hash: string; return_block_number: string;
  reserved_usdg_atomic: string; payout_tx_hash: string | null;
  purchase_execution_cost_usdg_atomic: string; return_execution_cost_usdg_atomic: string;
}
export async function getOperatorCycle(pool: SqlPool, cycleId: string): Promise<OperatorCycleRow | null> {
  const client = await pool.connect();
  try {
    const result = await client.query<OperatorCycleRow>(
      `SELECT c.id,c.trader_id,c.wallet_address,c.status,
              c.purchase_cost_usdg_atomic::text,c.total_payout_usdg_atomic::text,
              c.abc_acquired_atomic::text,c.abc_returned_atomic::text,
              c.return_tx_hash,c.return_block_number::text,
              c.reserved_usdg_atomic::text,c.payout_tx_hash,
              c.purchase_execution_cost_usdg_atomic::text,c.return_execution_cost_usdg_atomic::text
         FROM abc_private.participant_cycles c
         JOIN abc_private.traders t ON t.id=c.trader_id
        WHERE c.id=$1 AND lower(t.wallet_address)=lower(c.wallet_address)`,
      [cycleId],
    );
    return result.rows[0] ?? null;
  } finally { client.release(); }
}

export async function finalizeParticipantCyclePayout(
  pool: SqlPool,
  cycle: OperatorCycleRow,
  payout: Awaited<ReturnType<SettlementVerifier["verifyTreasuryPayout"]>>,
): Promise<{ status: "SETTLED" | "CANCELLED"; actualSpentUsdGAtomic: bigint; realizedReturnUsdGAtomic: bigint; realizedReturnBps: number }> {
  const reserved = BigInt(cycle.reserved_usdg_atomic);
  const actualSpent = payout.payoutAmountUsdGAtomic + payout.payoutExecutionCostUsdGAtomic;
  if (actualSpent > reserved) throw new Error("FINALIZED_PAYOUT_EXCEEDS_ACCRUED_BUYBACK_RESERVATION");
  const realizedReturn = cycle.status === "CANCEL_PENDING" ? 0n :
    payout.payoutAmountUsdGAtomic - BigInt(cycle.purchase_cost_usdg_atomic) -
    BigInt(cycle.purchase_execution_cost_usdg_atomic) -
    BigInt(cycle.return_execution_cost_usdg_atomic) - payout.payoutExecutionCostUsdGAtomic;
  const realizedReturnBps = cycle.status === "CANCEL_PENDING" ? 0 :
    Number(realizedReturn * 10_000n / BigInt(cycle.purchase_cost_usdg_atomic));
  const finalStatus = cycle.status === "CANCEL_PENDING" ? "CANCELLED" : "SETTLED";
  const client = await pool.connect();
  let open = false;
  try {
    await client.query("BEGIN ISOLATION LEVEL READ COMMITTED"); open = true;
    await client.query("SELECT id FROM abc_private.traders WHERE id=$1 FOR UPDATE", [cycle.trader_id]);
    await client.query("SELECT singleton FROM abc_private.treasury_state WHERE singleton=true FOR UPDATE");
    const locked = await client.query<OperatorCycleRow>(
      "SELECT id,trader_id,wallet_address,status,purchase_cost_usdg_atomic::text,total_payout_usdg_atomic::text,abc_acquired_atomic::text,abc_returned_atomic::text,return_tx_hash,return_block_number::text,reserved_usdg_atomic::text,payout_tx_hash,purchase_execution_cost_usdg_atomic::text,return_execution_cost_usdg_atomic::text FROM abc_private.participant_cycles WHERE id=$1 AND trader_id=$2 FOR UPDATE",
      [cycle.id, cycle.trader_id],
    );
    const current = locked.rows[0];
    if (!current) throw new Error("PARTICIPANT_CYCLE_NOT_FOUND");
    if (current.status === "SETTLED" || current.status === "CANCELLED") {
      if (current.payout_tx_hash?.toLowerCase() !== payout.payoutTxHash.toLowerCase()) {
        throw new Error("CYCLE_ALREADY_PAID_WITH_DIFFERENT_TRANSACTION");
      }
      await client.query("COMMIT"); open = false;
      return { status: current.status, actualSpentUsdGAtomic: actualSpent, realizedReturnUsdGAtomic: realizedReturn, realizedReturnBps };
    }
    if (current.status !== "PAYOUT_QUEUED" && current.status !== "CANCEL_PENDING") {
      throw new Error("PARTICIPANT_CYCLE_NOT_READY_FOR_PAYOUT");
    }
    const configuredVault = process.env.ABC_PAYOUT_VAULT_ADDRESS ?? "";
    if (/^0x[0-9a-f]{40}$/i.test(configuredVault)) {
      const competingVaultPayout = await client.query(
        `SELECT id FROM abc_private.execution_journal
          WHERE (idempotency_key=$1 OR idempotency_key LIKE $2)
            AND status IN ('RESERVED','SUBMITTED')
            AND lower(request_payload->>'to') = lower($3)
            AND (transaction_hash IS NULL OR lower(transaction_hash) <> lower($4))
          FOR UPDATE`,
        [`abc-payout:${cycle.id}`,`abc-payout:${cycle.id}:%`, configuredVault, payout.payoutTxHash],
      );
      if (competingVaultPayout.rows.length > 0) {
        throw new Error("PARTICIPANT_CYCLE_HAS_ACTIVE_VAULT_PAYOUT");
      }
    }
    if (current.return_tx_hash.toLowerCase() !== cycle.return_tx_hash.toLowerCase() ||
        BigInt(current.return_block_number) !== BigInt(cycle.return_block_number) ||
        BigInt(current.total_payout_usdg_atomic) !== payout.payoutAmountUsdGAtomic ||
        BigInt(current.reserved_usdg_atomic) !== reserved) {
      throw new Error("PARTICIPANT_CYCLE_PAYOUT_TERMS_CHANGED");
    }
    const treasury = await client.query(
      `UPDATE abc_private.treasury_state
          SET buyback_accrued_committed_usdg=buyback_accrued_committed_usdg-$1,
              buyback_accrued_spent_usdg=buyback_accrued_spent_usdg+$2,
              updated_at=clock_timestamp()
        WHERE singleton=true AND buyback_accrued_committed_usdg >= $1
        RETURNING singleton`,
      [reserved.toString(),actualSpent.toString()],
    );
    if (treasury.rowCount !== 1) throw new Error("CYCLE_PAYOUT_EXCEEDS_ACCRUED_BUYBACK_COMMITMENT");
    const journalId = randomUUID();
    await client.query(
      `INSERT INTO abc_private.treasury_ledger
         (journal_id,account,delta_usdg_atomic,event_type,reference_id,idempotency_key)
       VALUES
         ($1,'BUYBACK_ACCRUED_COMMITTED',$2,'BUYBACK_SETTLEMENT',$3,$4),
         ($1,'BUYBACK_ACCRUED_SPENT',$5,'BUYBACK_SETTLEMENT',$3,$6)`,
      [journalId,(-reserved).toString(),cycle.id,`cycle-payout:${cycle.id}:${journalId}:accrued-committed`,
       actualSpent.toString(),`cycle-payout:${cycle.id}:${journalId}:accrued-spent`],
    );
    const updated = await client.query(
      `UPDATE abc_private.participant_cycles
          SET status=$2,payout_tx_hash=$3,payout_log_index=$4,
              actual_payout_usdg_atomic=$5,actual_payout_execution_cost_usdg_atomic=$6,
              settled_at=clock_timestamp(),reserved_usdg_atomic=NULL,updated_at=clock_timestamp()
        WHERE id=$1 AND status IN ('PAYOUT_QUEUED','CANCEL_PENDING')
        RETURNING id`,
      [cycle.id,finalStatus,payout.payoutTxHash,payout.payoutLogIndex,
       payout.payoutAmountUsdGAtomic.toString(),payout.payoutExecutionCostUsdGAtomic.toString()],
    );
    if (updated.rowCount !== 1) throw new Error("PARTICIPANT_CYCLE_FINALIZATION_STATE_CHANGED");
    await client.query("COMMIT"); open = false;
    return { status: finalStatus, actualSpentUsdGAtomic: actualSpent, realizedReturnUsdGAtomic: realizedReturn, realizedReturnBps };
  } catch(error) {
    if(open){try{await client.query("ROLLBACK");}catch{/* preserve original */}}
    throw error;
  } finally { client.release(); }
}

async function queryTreasuryOperator<T>(pool: SqlPool, sql: string, values: unknown[] = []) {
  const client = await pool.connect();
  try { return await client.query<T>(sql, values); }
  finally { client.release(); }
}

export function createTreasurySettlementOperatorHandler(dependencies: TreasuryOperatorDependencies) {
  return async (request: Request): Promise<Response> => {
    if (request.method !== "GET" && request.method !== "POST") {
      return json(405, { error: "METHOD_NOT_ALLOWED" });
    }
    const authorization = request.headers.get("authorization") ?? "";
    const token = authorization.startsWith("Bearer ") ? authorization.slice(7) : "";
    if (!token) return json(401, { error: "AUTHENTICATION_REQUIRED" });

    let identity: TreasuryOperatorIdentity | null = null;
    try { identity = await dependencies.verifyIdentity(token); }
    catch { return json(401, { error: "AUTHENTICATION_REQUIRED" }); }
    if (!identity || identity.walletAddress.toLowerCase() !== ABC_PONS_V4_MARKET.centralWallet.toLowerCase()) {
      return json(401, { error: "TREASURY_OPERATOR_REQUIRED" });
    }
    const operator = await queryTreasuryOperator<{ allowed: number }>(dependencies.pool,
      `SELECT 1 AS allowed FROM abc_private.traders
        WHERE auth_user_id = $1 AND lower(wallet_address) = $2 AND status = 'ACTIVE'`,
      [identity.id, ABC_PONS_V4_MARKET.centralWallet.toLowerCase()],
    );
    if (!operator.rows[0]) return json(401, { error: "TREASURY_OPERATOR_REQUIRED" });

    if (request.method === "GET") {
      try {
        const pending = await queryTreasuryOperator<PendingOperatorSettlementRow>(dependencies.pool,
          `SELECT * FROM (
             SELECT q.id AS quote_id, t.wallet_address AS participant_wallet,
                    q.purchase_cost_usdg_atomic::text, q.buyback_amount_usdg_atomic::text,
                    q.abc_quantity_atomic::text,
                    si.participant_buy_tx_hash, si.participant_transfer_tx_hash,
                    si.participant_transfer_block_number::text,
                    si.actual_abc_transferred_atomic::text, q.issued_at,
                    false AS is_cycle, NULL::text AS cycle_status
               FROM abc_private.settlement_intents si
               JOIN abc_private.quotes q ON q.id = si.quote_id
               JOIN abc_private.traders t ON t.id = q.trader_id
               JOIN abc_private.quote_reservations qr ON qr.quote_id = q.id
              WHERE si.status = 'AWAITING_TREASURY_PAYOUT'
                AND q.status = 'ACCEPTED'
                AND qr.status = 'ACTIVE'
             UNION ALL
             SELECT c.id AS quote_id, c.wallet_address AS participant_wallet,
                    c.purchase_cost_usdg_atomic::text, c.total_payout_usdg_atomic::text,
                    c.abc_acquired_atomic::text,
                    c.purchase_tx_hash AS participant_buy_tx_hash,
                    c.return_tx_hash AS participant_transfer_tx_hash,
                    c.return_block_number::text AS participant_transfer_block_number,
                    c.abc_returned_atomic::text AS actual_abc_transferred_atomic,
                    c.payout_queue_entered_at AS issued_at,
                    true AS is_cycle,c.status AS cycle_status
               FROM abc_private.participant_cycles c
              WHERE c.status IN ('PAYOUT_QUEUED','CANCEL_PENDING')
                AND COALESCE(c.estimated_payout_at,c.payout_queue_entered_at) <= clock_timestamp()
           ) pending_rows
           ORDER BY issued_at ASC
           LIMIT 100`,
        );
        return json(200, {
          pending: pending.rows.map((row) => ({
            quoteId: row.quote_id,
            participantWallet: row.participant_wallet,
            purchaseCostUsdGAtomic: row.purchase_cost_usdg_atomic,
            buybackAmountUsdGAtomic: row.buyback_amount_usdg_atomic,
            abcQuantityAtomic: row.abc_quantity_atomic,
            actualAbcTransferredAtomic: row.actual_abc_transferred_atomic,
            participantBuyTxHash: row.participant_buy_tx_hash,
            participantTransferTxHash: row.participant_transfer_tx_hash,
            participantTransferBlockNumber: row.participant_transfer_block_number,
            quoteIssuedAt: row.issued_at.toISOString(),
            isCycle: row.is_cycle === true,
            cycleStatus: row.cycle_status ?? null,
          })),
        });
      } catch {
        return json(503, { error: "TREASURY_SETTLEMENT_QUEUE_UNAVAILABLE" });
      }
    }

    if (!dependencies.verifier) return json(503, { error: "SETTLEMENT_VERIFIER_UNAVAILABLE" });
    const body = await request.json().catch(() => null) as { quoteId?: unknown; payoutTxHash?: unknown } | null;
    if (!body || typeof body.quoteId !== "string" || !UUID.test(body.quoteId) ||
        typeof body.payoutTxHash !== "string" || !TX_HASH.test(body.payoutTxHash)) {
      return json(400, { error: "INVALID_PAYOUT_VERIFICATION_REQUEST" });
    }
    try {
      const cycle = await getOperatorCycle(dependencies.pool, body.quoteId);
      if (cycle) {
        if (cycle.status === "SETTLED" || cycle.status === "CANCELLED") {
          if (cycle.payout_tx_hash?.toLowerCase() !== body.payoutTxHash.toLowerCase()) {
            return json(409, { error: "CYCLE_ALREADY_PAID_WITH_DIFFERENT_PAYOUT" });
          }
          let referralReward = { accrued: false, rewardUsdGAtomic: "0", pending: false };
          if (cycle.status === "SETTLED") {
            try {
              const reward = await accrueParticipantCycleReferralReward(dependencies.pool, cycle.id);
              referralReward = { accrued: reward.accrued, rewardUsdGAtomic: reward.rewardUsdGAtomic.toString(), pending: false };
            } catch { referralReward = { accrued: false, rewardUsdGAtomic: "0", pending: true }; }
          }
          return json(200, { status: cycle.status, cycleId: cycle.id, referralReward });
        }
        if (cycle.status !== "PAYOUT_QUEUED" && cycle.status !== "CANCEL_PENDING") {
          return json(409, { error: "PARTICIPANT_CYCLE_NOT_READY_FOR_PAYOUT" });
        }
        if (!await executionReceiptEvidenceAllowsSettlement(
          dependencies.pool, body.payoutTxHash, dependencies.rpc, true, {
            cycleId: cycle.id,
            participantWallet: cycle.wallet_address,
            amountUsdGAtomic: BigInt(cycle.total_payout_usdg_atomic),
            tokenAddress: ABC_PONS_V4_MARKET.quoteAssetAddress,
          },
        )) {
          return json(409, { error: "FINALIZED_EXECUTION_RECEIPT_EVIDENCE_REQUIRED" });
        }
        const payout = await dependencies.verifier.verifyTreasuryPayout({
          participantWallet: cycle.wallet_address,
          minimumBlockNumber: BigInt(cycle.return_block_number),
          participantTransferTxHash: cycle.return_tx_hash,
          buybackAmountUsdGAtomic: BigInt(cycle.total_payout_usdg_atomic),
          payoutTxHash: body.payoutTxHash,
        });
        const finalized = await finalizeParticipantCyclePayout(dependencies.pool, cycle, payout);
        let referralReward = { accrued: false, rewardUsdGAtomic: "0", pending: false };
        if (finalized.status === "SETTLED") {
          try {
            const reward = await accrueParticipantCycleReferralReward(dependencies.pool, cycle.id);
            referralReward = { accrued: reward.accrued, rewardUsdGAtomic: reward.rewardUsdGAtomic.toString(), pending: false };
          } catch { referralReward = { accrued: false, rewardUsdGAtomic: "0", pending: true }; }
        }
        return json(200, {
          status: finalized.status, cycleId: cycle.id,
          actualSpentUsdGAtomic: finalized.actualSpentUsdGAtomic.toString(),
          payoutAmountUsdGAtomic: payout.payoutAmountUsdGAtomic.toString(),
          realizedReturnUsdGAtomic: finalized.realizedReturnUsdGAtomic.toString(),
          realizedReturnBps: finalized.realizedReturnBps,
          referralReward,
        });
      }
      const quote = await getOperatorQuote(dependencies.pool, body.quoteId);
      if (!quote) return json(404, { error: "QUOTE_NOT_FOUND" });
      const intent = await getIntent(dependencies.pool, body.quoteId);
      if (!intent || intent.trader_id !== quote.trader_id ||
          intent.participant_wallet.toLowerCase() !== quote.wallet_address.toLowerCase()) {
        return json(409, { error: "SETTLEMENT_INTENT_NOT_FOUND" });
      }

      if (quote.quote_status === "SETTLED") {
        const saved = await queryTreasuryOperator<SettlementRow>(dependencies.pool,
          `SELECT id, transaction_hash, realized_return_usdg_atomic::text, realized_return_bps
             FROM abc_private.settlements WHERE settlement_intent_id = $1`,
          [intent.id],
        );
        const settlement = saved.rows[0];
        if (!settlement || settlement.transaction_hash.toLowerCase() !== body.payoutTxHash.toLowerCase()) {
          return json(409, { error: "QUOTE_ALREADY_SETTLED_WITH_DIFFERENT_PAYOUT" });
        }
        const referralReward = await accrueReferralReward(dependencies.pool, settlement.id)
          .catch(() => ({ accrued: false, rewardUsdGAtomic: 0n }));
        return json(200, {
          status: "SETTLED",
          settlementId: settlement.id,
          realizedReturnUsdGAtomic: settlement.realized_return_usdg_atomic,
          realizedReturnBps: settlement.realized_return_bps,
          referralReward: {
            accrued: referralReward.accrued,
            rewardUsdGAtomic: referralReward.rewardUsdGAtomic.toString(),
          },
        });
      }

      if (quote.quote_status !== "ACCEPTED" || quote.reservation_status !== "ACTIVE" ||
          intent.status !== "AWAITING_TREASURY_PAYOUT") {
        return json(409, { error: "SETTLEMENT_NOT_READY_FOR_TREASURY_PAYOUT" });
      }
      if (!await executionReceiptEvidenceAllowsSettlement(dependencies.pool, body.payoutTxHash, dependencies.rpc)) {
        return json(409, { error: "FINALIZED_EXECUTION_RECEIPT_EVIDENCE_REQUIRED" });
      }
      const payout = await dependencies.verifier.verifyTreasuryPayout({
        participantWallet: quote.wallet_address,
        minimumBlockNumber: BigInt(intent.participant_transfer_block_number),
        participantTransferTxHash: intent.participant_transfer_tx_hash,
        buybackAmountUsdGAtomic: BigInt(quote.buyback_amount_usdg_atomic),
        payoutTxHash: body.payoutTxHash,
      });
      const finalized = await finalizeSettlement(dependencies.pool, quote, intent, payout);
      const referralReward = await accrueReferralReward(dependencies.pool, finalized.settlementId)
        .catch(() => ({ accrued: false, rewardUsdGAtomic: 0n }));
      return json(200, {
        status: "SETTLED",
        settlementId: finalized.settlementId,
        realizedReturnUsdGAtomic: finalized.realizedReturnUsdGAtomic.toString(),
        realizedReturnBps: finalized.realizedReturnBps,
        referralReward: {
          accrued: referralReward.accrued,
          rewardUsdGAtomic: referralReward.rewardUsdGAtomic.toString(),
        },
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : "";
      const conflict = /not finalized|wrong chain|wrong recipient|central-to-participant|exactly one|not found|not ready|already settled|mismatch|must transfer|did not succeed|receipt is incomplete|transaction failed/i.test(message);
      return json(conflict ? 409 : 503, {
        error: conflict ? "PAYOUT_VERIFICATION_REJECTED" : "SETTLEMENT_VERIFICATION_UNAVAILABLE",
      });
    }
  };
}
