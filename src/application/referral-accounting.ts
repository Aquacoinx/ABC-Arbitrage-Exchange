import { randomUUID } from "node:crypto";
import type { SqlPool } from "./quote-issuer.js";

const MINIMUM_WITHDRAWAL_USDG_ATOMIC = 10_000_000n; // USDG has 6 decimals.

interface ReferralSettlementRow {
  settlement_id: string;
  quote_id: string;
  trader_id: string;
  referrer_trader_id: string | null;
  finalized: boolean;
  quote_status: string;
  project_paid_usdg_atomic: string;
  buyback_amount_usdg_atomic: string;
  purchase_cost_usdg_atomic: string;
  execution_costs_usdg_atomic: string;
}
interface RewardRow { id: string; reward_usdg_atomic: string; }
interface WithdrawalRow { id: string; amount_usdg_atomic: string; status: string; }

function validUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

/**
 * Accrues one referral reward from a finalized quote-linked settlement.
 * The reward is 10% of actual realized additional return after verified execution costs.
 * Unique settlement/quote constraints and ledger idempotency prevent duplicates.
 */
export async function accrueReferralReward(pool: SqlPool, settlementId: string): Promise<{
  accrued: boolean; rewardId: string | null; rewardUsdGAtomic: bigint;
}> {
  if (!validUuid(settlementId)) throw new Error("Valid settlement UUID required");
  const client = await pool.connect();
  let open = false;
  try {
    await client.query("BEGIN ISOLATION LEVEL READ COMMITTED");
    open = true;
    const result = await client.query<ReferralSettlementRow>(
      `SELECT s.id AS settlement_id, s.quote_id, s.trader_id,
              t.referred_by_trader_id AS referrer_trader_id,
              s.finalized, q.status AS quote_status,
              s.project_paid_usdg_atomic::text,
              q.buyback_amount_usdg_atomic::text,
              COALESCE(s.actual_purchase_cost_usdg_atomic,q.purchase_cost_usdg_atomic)::text AS purchase_cost_usdg_atomic,
              COALESCE(s.actual_execution_costs_usdg_atomic,q.execution_costs_usdg_atomic)::text AS execution_costs_usdg_atomic
         FROM abc_private.settlements s
         JOIN abc_private.quotes q ON q.id = s.quote_id AND q.trader_id = s.trader_id
         JOIN abc_private.traders t ON t.id = s.trader_id
        WHERE s.id = $1
        FOR UPDATE OF s, q, t`,
      [settlementId],
    );
    const settlement = result.rows[0];
    if (!settlement || settlement.finalized !== true || settlement.quote_status !== "SETTLED") {
      throw new Error("Referral reward requires a finalized settlement for a settled quote");
    }
    if (!settlement.referrer_trader_id || settlement.referrer_trader_id === settlement.trader_id) {
      await client.query("COMMIT"); open = false;
      return { accrued: false, rewardId: null, rewardUsdGAtomic: 0n };
    }
    if (BigInt(settlement.project_paid_usdg_atomic) !== BigInt(settlement.buyback_amount_usdg_atomic)) {
      throw new Error("Finalized settlement amount does not match the immutable quote");
    }
    const realized = BigInt(settlement.project_paid_usdg_atomic) -
      BigInt(settlement.purchase_cost_usdg_atomic) -
      BigInt(settlement.execution_costs_usdg_atomic);
    if (realized <= 0n) {
      await client.query("COMMIT"); open = false;
      return { accrued: false, rewardId: null, rewardUsdGAtomic: 0n };
    }
    const reward = realized / 10n;
    if (reward <= 0n) {
      await client.query("COMMIT"); open = false;
      return { accrued: false, rewardId: null, rewardUsdGAtomic: 0n };
    }
    const inserted = await client.query<RewardRow>(
      `INSERT INTO abc_private.referral_rewards
         (settlement_id, quote_id, referrer_trader_id, referred_trader_id,
          realized_additional_return_usdg_atomic, reward_usdg_atomic, reward_bps)
       VALUES ($1,$2,$3,$4,$5,$6,1000)
       ON CONFLICT (settlement_id) DO NOTHING
       RETURNING id, reward_usdg_atomic::text`,
      [settlement.settlement_id, settlement.quote_id, settlement.referrer_trader_id,
       settlement.trader_id, realized.toString(), reward.toString()],
    );
    const saved = inserted.rows[0];
    if (!saved) {
      await client.query("COMMIT"); open = false;
      return { accrued: false, rewardId: null, rewardUsdGAtomic: 0n };
    }
    await client.query(
      `INSERT INTO abc_private.referral_ledger
         (referrer_trader_id,event_type,delta_usdg_atomic,reward_id,idempotency_key)
       VALUES ($1,'REWARD_ACCRUAL',$2,$3,$4)`,
      [settlement.referrer_trader_id, reward.toString(), saved.id, "referral-accrual:" + settlement.settlement_id],
    );
    await client.query("COMMIT"); open = false;
    return { accrued: true, rewardId: saved.id, rewardUsdGAtomic: BigInt(saved.reward_usdg_atomic) };
  } catch (error) {
    if (open) { try { await client.query("ROLLBACK"); } catch { /* preserve original error */ } }
    throw error;
  } finally { client.release(); }
}

/**
 * Accrues a referral reward only after a participant cycle has a verified,
 * finalized treasury payout. The 10% is calculated on realized additional
 * return after participant purchase, ABC return and treasury payout gas costs.
 */
export async function accrueParticipantCycleReferralReward(pool: SqlPool, cycleId: string): Promise<{
  accrued: boolean; rewardId: string | null; rewardUsdGAtomic: bigint;
}> {
  if (!validUuid(cycleId)) throw new Error("Valid participant cycle UUID required");
  const client = await pool.connect();
  let open = false;
  try {
    await client.query("BEGIN ISOLATION LEVEL READ COMMITTED"); open = true;
    const result = await client.query<{
      id: string; trader_id: string; referrer_trader_id: string | null; status: string;
      actual_payout_usdg_atomic: string; total_payout_usdg_atomic: string;
      purchase_cost_usdg_atomic: string; purchase_execution_cost_usdg_atomic: string;
      return_execution_cost_usdg_atomic: string; actual_payout_execution_cost_usdg_atomic: string | null;
      payout_tx_hash: string | null; settled_at: Date | null;
    }>(
      `SELECT c.id,c.trader_id,t.referred_by_trader_id AS referrer_trader_id,c.status,
              c.actual_payout_usdg_atomic::text,c.total_payout_usdg_atomic::text,
              c.purchase_cost_usdg_atomic::text,c.purchase_execution_cost_usdg_atomic::text,
              c.return_execution_cost_usdg_atomic::text,
              c.actual_payout_execution_cost_usdg_atomic::text,
              c.payout_tx_hash,c.settled_at
         FROM abc_private.participant_cycles c
         JOIN abc_private.traders t ON t.id=c.trader_id
        WHERE c.id=$1
        FOR UPDATE OF c,t`,
      [cycleId],
    );
    const cycle = result.rows[0];
    if (!cycle || cycle.status !== "SETTLED" || !cycle.payout_tx_hash || !cycle.settled_at ||
        cycle.actual_payout_execution_cost_usdg_atomic === null ||
        BigInt(cycle.actual_payout_usdg_atomic) !== BigInt(cycle.total_payout_usdg_atomic)) {
      throw new Error("Referral reward requires a finalized, verified participant cycle payout");
    }
    if (!cycle.referrer_trader_id || cycle.referrer_trader_id === cycle.trader_id) {
      await client.query("COMMIT"); open = false;
      return { accrued: false, rewardId: null, rewardUsdGAtomic: 0n };
    }
    const realized = BigInt(cycle.actual_payout_usdg_atomic) -
      BigInt(cycle.purchase_cost_usdg_atomic) -
      BigInt(cycle.purchase_execution_cost_usdg_atomic) -
      BigInt(cycle.return_execution_cost_usdg_atomic) -
      BigInt(cycle.actual_payout_execution_cost_usdg_atomic);
    if (realized <= 0n) {
      await client.query("COMMIT"); open = false;
      return { accrued: false, rewardId: null, rewardUsdGAtomic: 0n };
    }
    const reward = realized / 10n;
    if (reward <= 0n) {
      await client.query("COMMIT"); open = false;
      return { accrued: false, rewardId: null, rewardUsdGAtomic: 0n };
    }
    const inserted = await client.query<RewardRow>(
      `INSERT INTO abc_private.referral_rewards
         (participant_cycle_id,referrer_trader_id,referred_trader_id,
          realized_additional_return_usdg_atomic,reward_usdg_atomic,reward_bps)
       VALUES ($1,$2,$3,$4,$5,1000)
       ON CONFLICT (participant_cycle_id) DO NOTHING
       RETURNING id,reward_usdg_atomic::text`,
      [cycle.id,cycle.referrer_trader_id,cycle.trader_id,realized.toString(),reward.toString()],
    );
    const saved = inserted.rows[0];
    if (!saved) {
      await client.query("COMMIT"); open = false;
      return { accrued: false, rewardId: null, rewardUsdGAtomic: 0n };
    }
    await client.query(
      `INSERT INTO abc_private.referral_ledger
         (referrer_trader_id,event_type,delta_usdg_atomic,reward_id,idempotency_key)
       VALUES ($1,'REWARD_ACCRUAL',$2,$3,$4)`,
      [cycle.referrer_trader_id,reward.toString(),saved.id,"referral-cycle-accrual:"+cycle.id],
    );
    await client.query("COMMIT"); open = false;
    return { accrued: true, rewardId: saved.id, rewardUsdGAtomic: BigInt(saved.reward_usdg_atomic) };
  } catch(error) {
    if(open){try{await client.query("ROLLBACK");}catch{/* preserve original */}}
    throw error;
  } finally { client.release(); }
}

/**
 * Requests withdrawal of the referrer's full available balance once it reaches
 * $10. If operations funds are short, the request stays PENDING_FUNDS. When
 * funded, the amount is reserved from operations; no blockchain transfer occurs.
 */
export async function requestReferralWithdrawal(
  pool: SqlPool,
  referrerTraderId: string,
  idempotencyKey: string,
): Promise<{ withdrawalId: string; amountUsdGAtomic: bigint; status: string }> {
  if (!validUuid(referrerTraderId) || !idempotencyKey.trim() || idempotencyKey.length > 200) {
    throw new Error("Valid referrer UUID and idempotency key required");
  }
  const client = await pool.connect();
  let open = false;
  try {
    await client.query("BEGIN ISOLATION LEVEL READ COMMITTED");
    open = true;
    const trader = await client.query<{ id: string }>(
      "SELECT id FROM abc_private.traders WHERE id=$1 FOR UPDATE", [referrerTraderId],
    );
    if (!trader.rows[0]) throw new Error("Referrer not found");
    const existing = await client.query<WithdrawalRow>(
      "SELECT id,amount_usdg_atomic::text,status FROM abc_private.referral_withdrawals WHERE idempotency_key=$1 AND referrer_trader_id=$2 FOR UPDATE",
      [idempotencyKey, referrerTraderId],
    );
    if (existing.rows[0]) {
      await client.query("COMMIT"); open = false;
      return { withdrawalId: existing.rows[0].id, amountUsdGAtomic: BigInt(existing.rows[0].amount_usdg_atomic), status: existing.rows[0].status };
    }
    const pending = await client.query<WithdrawalRow>(
      `SELECT id,amount_usdg_atomic::text,status FROM abc_private.referral_withdrawals
        WHERE referrer_trader_id=$1 AND status IN ('PENDING_FUNDS','RESERVED_FOR_MANUAL_PAYOUT')
        ORDER BY requested_at LIMIT 1 FOR UPDATE`,
      [referrerTraderId],
    );
    if (pending.rows[0]) {
      await client.query("COMMIT"); open = false;
      return { withdrawalId: pending.rows[0].id, amountUsdGAtomic: BigInt(pending.rows[0].amount_usdg_atomic), status: pending.rows[0].status };
    }
    const balance = await client.query<{ balance: string }>(
      "SELECT COALESCE(sum(delta_usdg_atomic),0)::text AS balance FROM abc_private.referral_ledger WHERE referrer_trader_id=$1",
      [referrerTraderId],
    );
    const amount = BigInt(balance.rows[0]?.balance ?? "0");
    if (amount < MINIMUM_WITHDRAWAL_USDG_ATOMIC) throw new Error("MINIMUM_REFERRAL_WITHDRAWAL_NOT_REACHED");
    const withdrawalId = randomUUID();
    const treasury = await client.query<{ operations: string }>(
      "SELECT operations_retained_usdg::text AS operations FROM abc_private.treasury_state WHERE singleton=true FOR UPDATE",
    );
    if (!treasury.rows[0]) throw new Error("ABC treasury state is not initialized");
    const available = BigInt(treasury.rows[0].operations);
    const status = available >= amount ? "RESERVED_FOR_MANUAL_PAYOUT" : "PENDING_FUNDS";
    await client.query(
      `INSERT INTO abc_private.referral_withdrawals
         (id,referrer_trader_id,amount_usdg_atomic,status,idempotency_key,reserved_at)
       VALUES ($1,$2,$3,$4,$5,CASE WHEN $4='RESERVED_FOR_MANUAL_PAYOUT' THEN clock_timestamp() ELSE NULL END)`,
      [withdrawalId, referrerTraderId, amount.toString(), status, idempotencyKey],
    );
    if (status === "RESERVED_FOR_MANUAL_PAYOUT") {
      const debit = await client.query(
        `UPDATE abc_private.treasury_state
            SET operations_retained_usdg=operations_retained_usdg-$1, updated_at=clock_timestamp()
          WHERE singleton=true AND operations_retained_usdg >= $1 RETURNING singleton`,
        [amount.toString()],
      );
      if (debit.rowCount !== 1) throw new Error("Operations allocation changed during withdrawal reservation");
      await client.query(
        `INSERT INTO abc_private.referral_ledger
           (referrer_trader_id,event_type,delta_usdg_atomic,withdrawal_id,idempotency_key)
         VALUES ($1,'WITHDRAWAL_RESERVATION',$2,$3,$4)`,
        [referrerTraderId, (-amount).toString(), withdrawalId, "referral-withdrawal-reserve:" + withdrawalId],
      );
      await client.query(
        `INSERT INTO abc_private.treasury_ledger
           (journal_id,account,delta_usdg_atomic,event_type,reference_id,idempotency_key)
         VALUES ($1,'OPERATIONS_RETAINED',$2,'RESERVE_ALLOCATION',$1,$3)`,
        [withdrawalId, (-amount).toString(), "referral-operations-reserve:" + withdrawalId],
      );
    }
    await client.query("COMMIT"); open = false;
    return { withdrawalId, amountUsdGAtomic: amount, status };
  } catch (error) {
    if (open) { try { await client.query("ROLLBACK"); } catch { /* preserve original error */ } }
    throw error;
  } finally { client.release(); }
}

/** Moves a funded pending request into the manual-payout queue; never sends a transfer. */
export async function reservePendingReferralWithdrawal(
  pool: SqlPool, withdrawalId: string,
): Promise<"PENDING_FUNDS" | "RESERVED_FOR_MANUAL_PAYOUT"> {
  if (!validUuid(withdrawalId)) throw new Error("Valid withdrawal UUID required");
  const client = await pool.connect();
  let open = false;
  try {
    await client.query("BEGIN ISOLATION LEVEL READ COMMITTED"); open = true;
    const w = await client.query<WithdrawalRow & { referrer_trader_id: string }>(
      "SELECT id,referrer_trader_id,amount_usdg_atomic::text,status FROM abc_private.referral_withdrawals WHERE id=$1 FOR UPDATE",
      [withdrawalId],
    );
    const row = w.rows[0];
    if (!row) throw new Error("Referral withdrawal not found");
    if (row.status === "RESERVED_FOR_MANUAL_PAYOUT") {
      await client.query("COMMIT"); open = false;
      return "RESERVED_FOR_MANUAL_PAYOUT";
    }
    if (row.status !== "PENDING_FUNDS") {
      throw new Error("Referral withdrawal is not pending funds");
    }
    const treasury = await client.query<{ operations: string }>(
      "SELECT operations_retained_usdg::text AS operations FROM abc_private.treasury_state WHERE singleton=true FOR UPDATE",
    );
    const amount = BigInt(row.amount_usdg_atomic);
    if (!treasury.rows[0] || BigInt(treasury.rows[0].operations) < amount) {
      await client.query("COMMIT"); open = false; return "PENDING_FUNDS";
    }
    const debit = await client.query(
      `UPDATE abc_private.treasury_state
          SET operations_retained_usdg=operations_retained_usdg-$1, updated_at=clock_timestamp()
        WHERE singleton=true AND operations_retained_usdg >= $1 RETURNING singleton`,
      [amount.toString()],
    );
    if (debit.rowCount !== 1) throw new Error("Operations allocation changed during withdrawal reservation");
    await client.query(
      "UPDATE abc_private.referral_withdrawals SET status='RESERVED_FOR_MANUAL_PAYOUT',reserved_at=clock_timestamp() WHERE id=$1 AND status='PENDING_FUNDS'",
      [withdrawalId],
    );
    await client.query(
      `INSERT INTO abc_private.referral_ledger
         (referrer_trader_id,event_type,delta_usdg_atomic,withdrawal_id,idempotency_key)
       VALUES ($1,'WITHDRAWAL_RESERVATION',$2,$3,$4)`,
      [row.referrer_trader_id, (-amount).toString(), withdrawalId, "referral-withdrawal-reserve:" + withdrawalId],
    );
    await client.query(
      `INSERT INTO abc_private.treasury_ledger
         (journal_id,account,delta_usdg_atomic,event_type,reference_id,idempotency_key)
       VALUES ($1,'OPERATIONS_RETAINED',$2,'RESERVE_ALLOCATION',$1,$3)`,
      [withdrawalId, (-amount).toString(), "referral-operations-reserve:" + withdrawalId],
    );
    await client.query("COMMIT"); open = false; return "RESERVED_FOR_MANUAL_PAYOUT";
  } catch (error) {
    if (open) { try { await client.query("ROLLBACK"); } catch { /* preserve original error */ } }
    throw error;
  } finally { client.release(); }
}

/**
 * Retries referral accruals for finalized, settled profitable cycles. This
 * makes accrual recovery independent of a participant resubmitting a request.
 * The reward insert and referral-ledger entry remain idempotent per settlement.
 */
export async function retryUnaccruedReferralRewards(
  pool: SqlPool,
  limit = 100,
): Promise<{ scanned: number; accrued: number; skipped: number; failed: number }> {
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 500) {
    throw new Error("Referral retry batch limit must be between 1 and 500");
  }
  const client = await pool.connect();
  let settlements: string[];
  let cycles: string[] = [];
  try {
    const result = await client.query<{ id: string }>(
      `SELECT s.id
         FROM abc_private.settlements s
         JOIN abc_private.quotes q ON q.id=s.quote_id AND q.trader_id=s.trader_id
         JOIN abc_private.traders t ON t.id=s.trader_id
        WHERE s.finalized=true AND q.status='SETTLED'
          AND t.referred_by_trader_id IS NOT NULL
          AND t.referred_by_trader_id <> s.trader_id
          AND s.project_paid_usdg_atomic >
              COALESCE(s.actual_purchase_cost_usdg_atomic,q.purchase_cost_usdg_atomic)
              + COALESCE(s.actual_execution_costs_usdg_atomic,q.execution_costs_usdg_atomic)
              + 9
          AND NOT EXISTS (
            SELECT 1 FROM abc_private.referral_rewards rr WHERE rr.settlement_id=s.id
          )
        ORDER BY s.id ASC
        LIMIT $1`,
      [limit],
    );
    settlements = result.rows.map((row) => row.id);
    const remaining = Math.max(0, limit - settlements.length);
    if (remaining > 0) {
      const cycleResult = await client.query<{ id: string }>(
        `SELECT c.id
           FROM abc_private.participant_cycles c
           JOIN abc_private.traders t ON t.id=c.trader_id
          WHERE c.status='SETTLED' AND c.payout_tx_hash IS NOT NULL
            AND c.actual_payout_execution_cost_usdg_atomic IS NOT NULL
            AND t.referred_by_trader_id IS NOT NULL
            AND t.referred_by_trader_id <> c.trader_id
            AND c.actual_payout_usdg_atomic >
                c.purchase_cost_usdg_atomic + c.purchase_execution_cost_usdg_atomic
                + c.return_execution_cost_usdg_atomic + c.actual_payout_execution_cost_usdg_atomic + 9
            AND NOT EXISTS (
              SELECT 1 FROM abc_private.referral_rewards rr WHERE rr.participant_cycle_id=c.id
            )
          ORDER BY c.settled_at ASC,c.id ASC
          LIMIT $1`,
        [remaining],
      );
      cycles = cycleResult.rows.map((row) => row.id);
    }
  } finally {
    client.release();
  }

  let accrued = 0, skipped = 0, failed = 0;
  for (const settlementId of settlements) {
    try {
      const result = await accrueReferralReward(pool, settlementId);
      if (result.accrued) accrued++;
      else skipped++;
    } catch {
      failed++;
    }
  }
  for (const cycleId of cycles) {
    try {
      const result = await accrueParticipantCycleReferralReward(pool, cycleId);
      if (result.accrued) accrued++;
      else skipped++;
    } catch {
      failed++;
    }
  }
  return { scanned: settlements.length + cycles.length, accrued, skipped, failed };
}

/** Marks a manually executed payout only after an external verifier confirms finality. */
export async function confirmReferralPayout(
  pool: SqlPool, withdrawalId: string, transactionHash: string, finalized: boolean,
): Promise<void> {
  if (!validUuid(withdrawalId) || !/^0x[0-9a-fA-F]{64}$/.test(transactionHash) || finalized !== true) {
    throw new Error("Finalized payout evidence with a valid EVM transaction hash is required");
  }
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await client.query(
      `UPDATE abc_private.referral_withdrawals
          SET status='PAID', payout_transaction_hash=$2, paid_at=clock_timestamp()
        WHERE id=$1 AND status='RESERVED_FOR_MANUAL_PAYOUT'`,
      [withdrawalId, transactionHash],
    );
    if (result.rowCount !== 1) throw new Error("Referral withdrawal is not reserved or was already paid");
    await client.query("COMMIT");
  } catch (error) {
    try { await client.query("ROLLBACK"); } catch { /* preserve original error */ }
    throw error;
  } finally { client.release(); }
}
