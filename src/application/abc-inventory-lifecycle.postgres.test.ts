import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { Pool } from "pg";
import {
  createAbcParticipantCycle,
  requestDueAbcDeposits,
  requestAbcCycleCancellation,
  recordFinalizedParticipantAbcDeposit,
  recordFinalizedTreasuryAbcBuyback,
  reserveTreasuryAbcInventory,
  markAbcReturnSubmitted,
  recordFinalizedParticipantAbcReturn,
} from "./abc-inventory-lifecycle.js";
import { ABC_PONS_V4_MARKET as market } from "./abc-pons-v4-market.js";

const pool = new Pool({
  host: process.env.PGHOST ?? "localhost",
  port: Number(process.env.PGPORT ?? 5432),
  user: process.env.PGUSER ?? "abc_test",
  password: process.env.PGPASSWORD ?? "abc_test",
  database: process.env.PGDATABASE ?? "abc_test",
  max: 3,
});
test.after(async () => { await pool.end(); });
const hash = () => "0x" + randomBytes(32).toString("hex");

async function createCycle(wallet: string, now: Date): Promise<{cycleId:string;traderId:string}> {
  const trader = await pool.query<{id:string}>(
    "INSERT INTO abc_private.traders(auth_user_id,wallet_address,status) VALUES($1,$2,'ACTIVE') RETURNING id",
    [randomUUID(),wallet],
  );
  const traderId=trader.rows[0]!.id;
  const purchaseTime=new Date(now.getTime()-3*60*60*1000);
  const cycle=await pool.query<{id:string}>(
    `INSERT INTO abc_private.participant_cycles
      (trader_id,wallet_address,status,purchase_tx_hash,purchase_block_number,purchase_block_timestamp,
       purchase_swap_log_index,purchase_abc_log_index,purchase_usdg_log_indices,
       purchase_cost_usdg_atomic,abc_acquired_atomic,purchase_gas_cost_wei,
       purchase_execution_cost_usdg_atomic,hold_eligible_at)
     VALUES($1,$2,'PURCHASE_VERIFIED',$3,100,$4,1,2,'{3}',100,100,1,0,$5)
     RETURNING id`,
    [traderId,wallet,hash(),purchaseTime,new Date(now.getTime()-2*60*60*1000)],
  );
  return {cycleId:cycle.rows[0]!.id,traderId};
}

test("ABC lifecycle records verified buyback inventory, reserves it, and cancels with exact ABC principal",async()=>{
  const now=new Date();
  const buybackCycle=await createCycle(market.marketBuybackWallet.toLowerCase(),now);
  const participantWallet="0x"+randomBytes(20).toString("hex");
  const settlementCycle=await createCycle(participantWallet,now);
  const cancellationWallet="0x"+randomBytes(20).toString("hex");
  const cancellationCycle=await createCycle(cancellationWallet,now);
  const createdIds=[buybackCycle,settlementCycle,cancellationCycle];
  const buybackHash=hash();
  const buybackTime=new Date(now.getTime()+30*60_000);
  try {
    await pool.query(
      `INSERT INTO abc_private.participant_cycle_market_buybacks
        (cycle_id,status,executor_wallet_address,pool_id,usdg_spend_limit_atomic,
         expected_abc_output_atomic,minimum_abc_output_atomic,quote_evidence,
         execution_idempotency_key,transaction_hash,actual_usdg_spent_atomic,
         actual_abc_received_atomic,swap_log_index,abc_transfer_log_index,
         usdg_transfer_log_indices,block_number,block_timestamp,gas_cost_wei,
         execution_cost_usdg_atomic,submitted_at,finalized_at)
       VALUES($1,'FINALIZED',$2,$3,100,500,450,'{}'::jsonb,$4,$5,100,500,1,2,'{3}',123,$6,1,1,$6,$6)`,
      [buybackCycle.cycleId,market.marketBuybackWallet.toLowerCase(),market.poolId,
       "abc-inventory-test:"+buybackCycle.cycleId,buybackHash,buybackTime],
    );
    await recordFinalizedTreasuryAbcBuyback({
      pool,buybackCycleId:buybackCycle.cycleId,transactionHash:buybackHash,
      logIndex:2,blockNumber:123n,blockTimestamp:buybackTime,amountAbcAtomic:500n,
    });

    const expiry=await createAbcParticipantCycle({
      pool,cycleId:settlementCycle.cycleId,walletAddress:participantWallet,waitMs:7_200_000,now,
    });
    const dueAt=new Date(expiry.getTime()-3_600_000);
    const due=await requestDueAbcDeposits(pool,100,dueAt);
    assert.ok(due.some(x=>x.cycleId===settlementCycle.cycleId));
    const depositHash=hash();
    const deposit=await recordFinalizedParticipantAbcDeposit({
      pool,cycleId:settlementCycle.cycleId,walletAddress:participantWallet,amountAbcAtomic:100n,
      transactionHash:depositHash,logIndex:4,blockNumber:124n,blockTimestamp:new Date(dueAt.getTime()+1000),
    });
    assert.equal(deposit.status,"DEPOSIT_VERIFIED");
    const reservation=await reserveTreasuryAbcInventory({
      pool,cycleId:settlementCycle.cycleId,returnAmountAbcAtomic:150n,now:expiry,
    });
    assert.equal(reservation.reservedAbcAtomic,"150");
    assert.equal(reservation.availableAfterAbcAtomic,"350");
    const returnHash=hash();
    await markAbcReturnSubmitted({pool,cycleId:settlementCycle.cycleId,transactionHash:returnHash});
    await recordFinalizedParticipantAbcReturn({
      pool,cycleId:settlementCycle.cycleId,transactionHash:returnHash,logIndex:5,
      blockNumber:125n,blockTimestamp:new Date(expiry.getTime()+1000),actualAmountAbcAtomic:150n,
    });
    // The worker may retry journal reconciliation after a crash; the same finalized
    // receipt must not debit Treasury inventory or fail after settlement is committed.
    await recordFinalizedParticipantAbcReturn({
      pool,cycleId:settlementCycle.cycleId,transactionHash:returnHash,logIndex:5,
      blockNumber:125n,blockTimestamp:new Date(expiry.getTime()+1000),actualAmountAbcAtomic:150n,
    });
    const settled=await pool.query<{status:string;reservation_status:string}>(
      `SELECT s.status,r.status AS reservation_status FROM abc_private.participant_abc_cycle_state s
        JOIN abc_private.participant_abc_inventory_reservations r ON r.cycle_id=s.cycle_id
       WHERE s.cycle_id=$1`,[settlementCycle.cycleId]);
    assert.equal(settled.rows[0]?.status,"SETTLED");
    assert.equal(settled.rows[0]?.reservation_status,"CONSUMED");

    const cancelExpiry=await createAbcParticipantCycle({
      pool,cycleId:cancellationCycle.cycleId,walletAddress:cancellationWallet,waitMs:7_200_000,now,
    });
    const cancelDueAt=new Date(cancelExpiry.getTime()-3_600_000);
    await requestDueAbcDeposits(pool,100,cancelDueAt);
    const pendingCancel=await requestAbcCycleCancellation(pool,cancellationCycle.cycleId,cancellationWallet,cancelDueAt);
    assert.equal(pendingCancel.status,"CANCEL_REQUESTED");
    const principal=123n;
    const cancelDepositHash=hash();
    const received=await recordFinalizedParticipantAbcDeposit({
      pool,cycleId:cancellationCycle.cycleId,walletAddress:cancellationWallet,amountAbcAtomic:principal,
      transactionHash:cancelDepositHash,logIndex:6,blockNumber:126n,blockTimestamp:new Date(cancelDueAt.getTime()+1000),
    });
    assert.equal(received.status,"CANCEL_REFUND_QUEUED");
    assert.equal((await requestAbcCycleCancellation(pool,cancellationCycle.cycleId,cancellationWallet)).refundAmountAbcAtomic,"123");
    const refundHash=hash();
    await markAbcReturnSubmitted({pool,cycleId:cancellationCycle.cycleId,transactionHash:refundHash,cancellationRefund:true});
    await recordFinalizedParticipantAbcReturn({
      pool,cycleId:cancellationCycle.cycleId,transactionHash:refundHash,logIndex:7,
      blockNumber:127n,blockTimestamp:new Date(cancelDueAt.getTime()+2000),
      actualAmountAbcAtomic:principal,cancellationRefund:true,
    });
    const cancelled=await pool.query<{status:string;amount:string}>(
      `SELECT s.status,(COALESCE(sum(l.amount_abc_atomic) FILTER(WHERE l.direction='CREDIT'),0)
                -COALESCE(sum(l.amount_abc_atomic) FILTER(WHERE l.direction='DEBIT'),0))::text AS amount
         FROM abc_private.participant_abc_cycle_state s
         JOIN abc_private.treasury_abc_inventory_ledger l ON l.cycle_id=s.cycle_id
        WHERE s.cycle_id=$1 GROUP BY s.status`,[cancellationCycle.cycleId]);
    assert.equal(cancelled.rows[0]?.status,"CANCELLED");
    assert.equal(cancelled.rows[0]?.amount,"0");
  } finally {
    for(const item of createdIds){
      await pool.query("DELETE FROM abc_private.treasury_abc_inventory_ledger WHERE cycle_id=$1 OR buyback_cycle_id=$1",[item.cycleId]);
      await pool.query("DELETE FROM abc_private.participant_abc_inventory_reservations WHERE cycle_id=$1",[item.cycleId]);
      await pool.query("DELETE FROM abc_private.participant_abc_cycle_state WHERE cycle_id=$1",[item.cycleId]);
      await pool.query("DELETE FROM abc_private.participant_cycle_market_buybacks WHERE cycle_id=$1",[item.cycleId]);
      await pool.query("DELETE FROM abc_private.participant_cycles WHERE id=$1",[item.cycleId]);
      await pool.query("DELETE FROM abc_private.traders WHERE id=$1",[item.traderId]);
    }
  }
});
