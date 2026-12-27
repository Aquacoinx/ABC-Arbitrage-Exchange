import test from "node:test";
import assert from "node:assert/strict";
import { Pool } from "pg";
import {
  accrueReferralReward,
  confirmReferralPayout,
  requestReferralWithdrawal,
  reservePendingReferralWithdrawal,
  retryUnaccruedReferralRewards,
} from "./referral-accounting.js";

const pool = new Pool({
  host: process.env.PGHOST ?? "localhost",
  port: Number(process.env.PGPORT ?? 5432),
  user: process.env.PGUSER ?? "abc_test",
  password: process.env.PGPASSWORD ?? "abc_test",
  database: process.env.PGDATABASE ?? "abc_test",
  max: 2,
});

test("referral accrual is idempotent and withdrawals wait for operations funds and require $10", async () => {
  await pool.query(`TRUNCATE abc_private.referral_ledger, abc_private.referral_withdrawals,
    abc_private.referral_rewards, abc_private.settlements, abc_private.treasury_ledger,
    abc_private.quote_reservations, abc_private.quotes, abc_private.creator_fee_receipts,
    abc_private.queue_entries, abc_private.traders RESTART IDENTITY CASCADE`);
  await pool.query(`UPDATE abc_private.treasury_state
    SET creator_fees_received_usdg=0, buyback_available_usdg=1000000000,
        buyback_committed_usdg=0, buyback_spent_usdg=0, operations_retained_usdg=5000000
    WHERE singleton=true`);

  const referrer = await pool.query<{ id: string }>(
    "INSERT INTO abc_private.traders(wallet_address) VALUES($1) RETURNING id",
    ["0x0000000000000000000000000000000000000a01"],
  );
  const trader = await pool.query<{ id: string }>(
    "INSERT INTO abc_private.traders(wallet_address,referred_by_trader_id) VALUES($1,$2) RETURNING id",
    ["0x0000000000000000000000000000000000000a02", referrer.rows[0]!.id],
  );

  // The database itself must reject self-referral, even if an API guard is bypassed.
  await assert.rejects(
    pool.query("UPDATE abc_private.traders SET referred_by_trader_id=id WHERE id=$1", [referrer.rows[0]!.id]),
    (error: unknown) => (error as { code?: string }).code === "23514",
  );
  await pool.query("UPDATE abc_private.traders SET referral_code='ABCDEF1234567890' WHERE id=$1", [referrer.rows[0]!.id]);
  await assert.rejects(
    pool.query("UPDATE abc_private.traders SET referral_code='ABCDEF1234567890' WHERE id=$1", [trader.rows[0]!.id]),
    (error: unknown) => (error as { code?: string }).code === "23505",
  );
  const queue = await pool.query<{ id: string }>(
    `INSERT INTO abc_private.queue_entries
      (trader_id,status,waiting_period_ms,waiting_started_at,idempotency_key)
     VALUES($1,'COMPLETED',3600000,clock_timestamp()-interval '2 hours','referral-test-queue')
     RETURNING id`,
    [trader.rows[0]!.id],
  );

  async function createSettlement(paid: string, transactionHash: string) {
    const quote = await pool.query<{ id: string }>(
      `INSERT INTO abc_private.quotes
        (queue_entry_id,trader_id,status,purchase_cost_usdg_atomic,buyback_amount_usdg_atomic,
         abc_quantity_atomic,execution_costs_usdg_atomic,net_return_usdg_atomic,net_return_bps,
         issued_at,expires_at,analysis_evidence)
       VALUES($1,$2,'SETTLED',100000000,$3,1000,0,$4,$5,clock_timestamp()-interval '1 minute',
         clock_timestamp()+interval '1 minute','{"label":"TEST_ONLY_REFERRAL"}'::jsonb)
       RETURNING id`,
      [queue.rows[0]!.id, trader.rows[0]!.id, paid, (BigInt(paid)-100000000n).toString(), Number((BigInt(paid)-100000000n)*10000n/100000000n)],
    );
    const settlement = await pool.query<{ id: string }>(
      `INSERT INTO abc_private.settlements
        (quote_id,trader_id,transaction_hash,log_index,project_paid_usdg_atomic,project_received_abc_atomic,finalized)
       VALUES($1,$2,$3,0,$4,1000,true) RETURNING id`,
      [quote.rows[0]!.id, trader.rows[0]!.id, transactionHash, paid],
    );
    return settlement.rows[0]!.id;
  }

  const lossCycle = await createSettlement("99000000", "0x" + "f".repeat(64));
  const loss = await accrueReferralReward(pool, lossCycle);
  assert.equal(loss.accrued, false);

  const smallCycle = await createSettlement("103000000", "0x" + "a".repeat(64));
  const first = await accrueReferralReward(pool, smallCycle);
  assert.equal(first.accrued, true);
  assert.equal(first.rewardUsdGAtomic, 300000n); // 10% of 3 USDG realized return.
  const duplicate = await accrueReferralReward(pool, smallCycle);
  assert.equal(duplicate.accrued, false);

  for (let i = 0; i < 19; i++) {
    const cycle = await createSettlement("105000000", "0x" + i.toString(16).padStart(64, "0"));
    const reward = await accrueReferralReward(pool, cycle);
    assert.equal(reward.accrued, true);
    assert.equal(reward.rewardUsdGAtomic, 500000n); // 10% of 5 USDG realized return.
  }
  await assert.rejects(
    requestReferralWithdrawal(pool, referrer.rows[0]!.id, "below-minimum"),
    /MINIMUM_REFERRAL_WITHDRAWAL_NOT_REACHED/,
  );
  const finalCycle = await createSettlement("105000000", "0x" + "e".repeat(64));
  const finalReward = await accrueReferralReward(pool, finalCycle);
  assert.equal(finalReward.rewardUsdGAtomic, 500000n);

  // A finalized profitable settlement whose inline accrual failed is recovered
  // by the scheduled worker without a participant retry.
  await createSettlement("104000000", "0x" + "b".repeat(64));
  const retried = await retryUnaccruedReferralRewards(pool, 100);
  assert.equal(retried.scanned, 1); // Unprofitable finalized cycles must not occupy retry slots.
  assert.equal(retried.accrued, 1);
  assert.equal(retried.failed, 0);

  const belowMinimum = await pool.query<{ balance: string }>(
    "SELECT sum(delta_usdg_atomic)::text AS balance FROM abc_private.referral_ledger WHERE referrer_trader_id=$1",
    [referrer.rows[0]!.id],
  );
  assert.equal(BigInt(belowMinimum.rows[0]!.balance), 10700000n);
  const request = await requestReferralWithdrawal(pool, referrer.rows[0]!.id, "referral-test-withdrawal");
  assert.equal(request.amountUsdGAtomic, 10700000n);
  assert.equal(request.status, "PENDING_FUNDS");

  await pool.query("UPDATE abc_private.treasury_state SET operations_retained_usdg=20000000 WHERE singleton=true");
  assert.equal(await reservePendingReferralWithdrawal(pool, request.withdrawalId), "RESERVED_FOR_MANUAL_PAYOUT");
  const ops = await pool.query<{ amount: string; buyback: string }>(
    "SELECT operations_retained_usdg::text AS amount,buyback_available_usdg::text AS buyback FROM abc_private.treasury_state WHERE singleton=true",
  );
  assert.equal(BigInt(ops.rows[0]!.amount), 9300000n);
  assert.equal(BigInt(ops.rows[0]!.buyback), 1000000000n); // referral never touches buyback reserves.
  const treasuryDebit = await pool.query<{ delta: string; event_type: string; account: string }>(
    `SELECT delta_usdg_atomic::text AS delta,event_type,account
       FROM abc_private.treasury_ledger
      WHERE idempotency_key=$1`,
    ["referral-operations-reserve:" + request.withdrawalId],
  );
  assert.equal(treasuryDebit.rows.length, 1);
  assert.equal(BigInt(treasuryDebit.rows[0]!.delta), -10700000n);
  assert.equal(treasuryDebit.rows[0]!.account, "OPERATIONS_RETAINED");
  assert.equal(treasuryDebit.rows[0]!.event_type, "RESERVE_ALLOCATION");

  await confirmReferralPayout(pool, request.withdrawalId, "0x" + "c".repeat(64), true);
  await assert.rejects(
    confirmReferralPayout(pool, request.withdrawalId, "0x" + "d".repeat(64), true),
    /not reserved or was already paid/,
  );
  const paid = await pool.query<{ status: string }>(
    "SELECT status FROM abc_private.referral_withdrawals WHERE id=$1", [request.withdrawalId],
  );
  assert.equal(paid.rows[0]?.status, "PAID");
});

test.after(async () => { await pool.end(); });
