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
  markAbcReturnSubmitted,
  recordFinalizedParticipantAbcReturn,
  recordFinalizedParticipantAbcSale,
  reserveTreasuryAbcInventory,
} from "./abc-inventory-lifecycle.js";
import { accrueSettledAbcReturnReferralReward } from "./abc-return-referral-accounting.js";
import { ABC_PONS_V4_MARKET as market } from "./abc-pons-v4-market.js";
import { processDueAbcReturnQuotes } from "./abc-return-quote-worker.js";
import { returnBpsForWait } from "../domain/dynamic-quote.js";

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
  const referrerWallet="0x"+randomBytes(20).toString("hex");
  const referrerResult=await pool.query<{id:string}>(
    "INSERT INTO abc_private.traders(wallet_address,status) VALUES($1,'ACTIVE') RETURNING id",
    [referrerWallet],
  );
  const referrerTraderId=referrerResult.rows[0]!.id;
  await pool.query("UPDATE abc_private.traders SET referred_by_trader_id=$2 WHERE id=$1",
    [settlementCycle.traderId,referrerTraderId]);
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
    await assert.rejects(recordFinalizedParticipantAbcDeposit({
      pool,cycleId:settlementCycle.cycleId,walletAddress:participantWallet,amountAbcAtomic:100n,
      transactionHash:depositHash,logIndex:4,blockNumber:124n,blockTimestamp:new Date(dueAt.getTime()+1000),
    }),/ABC_DEPOSIT_NOT_EXPECTED/);
    const depositReplayCheck=await pool.query<{count:string}>(
      "SELECT count(*)::text AS count FROM abc_private.treasury_abc_inventory_ledger WHERE cycle_id=$1 AND source_type='PARTICIPANT_DEPOSIT'",
      [settlementCycle.cycleId]);
    assert.equal(depositReplayCheck.rows[0]?.count,"1");

    // A finalized chain event cannot be credited to a second participant cycle.
    const replayWallet="0x"+randomBytes(20).toString("hex");
    const replayCycle=await createCycle(replayWallet,now);createdIds.push(replayCycle);
    const replayExpiry=await createAbcParticipantCycle({
      pool,cycleId:replayCycle.cycleId,walletAddress:replayWallet,waitMs:7_200_000,now,
    });
    await requestDueAbcDeposits(pool,100,new Date(replayExpiry.getTime()-3_600_000));
    await assert.rejects(
      recordFinalizedParticipantAbcDeposit({
        pool,cycleId:replayCycle.cycleId,walletAddress:replayWallet,amountAbcAtomic:100n,
        transactionHash:depositHash,logIndex:4,blockNumber:124n,
        blockTimestamp:new Date(dueAt.getTime()+1000),
      }),
      (error:unknown)=>error instanceof Error && "code" in error && error.code==="23505",
    );
    const crossCycleReplayCheck=await pool.query<{event_count:string;replay_cycle_count:string}>(
      `SELECT
         (SELECT count(*)::text FROM abc_private.treasury_abc_inventory_ledger
           WHERE transaction_hash=$1 AND log_index=4 AND source_type='PARTICIPANT_DEPOSIT') AS event_count,
         (SELECT count(*)::text FROM abc_private.treasury_abc_inventory_ledger
           WHERE cycle_id=$2 AND source_type='PARTICIPANT_DEPOSIT') AS replay_cycle_count`,
      [depositHash,replayCycle.cycleId],
    );
    assert.equal(crossCycleReplayCheck.rows[0]?.event_count,"1");
    assert.equal(crossCycleReplayCheck.rows[0]?.replay_cycle_count,"0");
    const replayState=await pool.query<{status:string}>(
      "SELECT status FROM abc_private.participant_abc_cycle_state WHERE cycle_id=$1",[replayCycle.cycleId],
    );
    assert.equal(replayState.rows[0]?.status,"DEPOSIT_REQUESTED");

    const expiredAt=new Date(Date.now()-1000);
    const createdAt=new Date(expiredAt.getTime()-7_200_000);
    await pool.query("UPDATE abc_private.participant_abc_cycle_state SET created_at=$2,expires_at=$3,deposit_requested_at=$4 WHERE cycle_id=$1",
      [settlementCycle.cycleId,createdAt,expiredAt,new Date(expiredAt.getTime()-3_600_000)]);
    const quoteConfiguration={chainId:market.chainId,protocolVersion:"UNISWAP_V4_PONS_HOOK",poolType:"UNISWAP_V4_SINGLETON",
      tokenAddress:market.tokenAddress,poolAddress:market.poolManagerAddress,poolId:market.poolId,hookAddress:market.hookAddress,
      quoteAssetAddress:market.quoteAssetAddress,tokenDecimals:18,quoteAssetDecimals:6};
    const quoteProvider={readCycleEvidence:async(_configuration:unknown,inputUsdGAtomic:bigint,_wallet:string,quantity?:bigint)=>({
      source:"PONS_FAMILY",chainId:market.chainId,protocolVersion:"UNISWAP_V4_PONS_HOOK",poolType:"UNISWAP_V4_SINGLETON",
      tokenAddress:market.tokenAddress,poolAddress:market.poolManagerAddress,poolId:market.poolId,hookAddress:market.hookAddress,
      quoteAssetAddress:market.quoteAssetAddress,tokenDecimals:18,quoteAssetDecimals:6,inputUsdGAtomic,
      expectedAbcOutputAtomic:quantity!,minimumAbcOutputAtomic:quantity!*99n/100n,
      expectedUsdGReturnAtomic:inputUsdGAtomic+2000n,minimumUsdGReturnAtomic:inputUsdGAtomic+1000n,
      executionCostsUsdGAtomic:100n,priceImpactBps:100n,availableDepthUsdGAtomic:inputUsdGAtomic*2n,
      observedAtMs:Date.now()-100,expiresAtMs:Date.now()+20_000,poolIdentityVerified:true,
      hookFeeConfiguration:{creatorTaxBps:200,protocolFeeShareBps:3000,hookFeeBps:100,creatorFeeBps:270,
        protocolFeeBps:30,buybackBurnBps:5000,maxInternalPriceImpactBps:300,buybackEnabled:false,buybackVestingSeconds:0n},
      executionCostEvidence:{gasUnits:"300000",gasPriceWei:"100",ethUsdAnswer:"2000",usdgUsdAnswer:"1",safetyMultiplier:"2"},
    })};
    const quoteResult=await processDueAbcReturnQuotes({pool,provider:quoteProvider as never,configuration:quoteConfiguration,limit:5});
    assert.equal(quoteResult.scanned,1);assert.equal(quoteResult.queued,1);assert.equal(quoteResult.failed,0);
    const queued=await pool.query<{amount:string;reserved:string;target:string;bps:number;status:string}>(
      "SELECT s.return_amount_abc_atomic::text amount,r.amount_abc_atomic::text reserved,s.return_target_usdg_atomic::text target,s.return_bps bps,s.status FROM abc_private.participant_abc_cycle_state s JOIN abc_private.participant_abc_inventory_reservations r ON r.cycle_id=s.cycle_id WHERE s.cycle_id=$1",[settlementCycle.cycleId]);
    const queuedRow=queued.rows[0]!;const returnAmount=BigInt(queuedRow.amount);
    assert.equal(queuedRow.status,"RETURN_QUEUED");assert.equal(queuedRow.reserved,queuedRow.amount);
    assert.ok(returnAmount>100n);assert.ok(BigInt(queuedRow.target)>100n);
    assert.equal(queuedRow.bps,Number(returnBpsForWait(7_200_000)));
    const returnHash=hash();
    await markAbcReturnSubmitted({pool,cycleId:settlementCycle.cycleId,transactionHash:returnHash});
    await assert.rejects(recordFinalizedParticipantAbcReturn({pool,cycleId:settlementCycle.cycleId,transactionHash:returnHash,logIndex:5,
      blockNumber:125n,blockTimestamp:new Date(expiry.getTime()+1000),actualAmountAbcAtomic:returnAmount+1n}),/ABC_RETURN_FINALIZATION_MISMATCH/);
    const stillSubmitted=await pool.query<{status:string;reservation_status:string}>(
      `SELECT s.status,r.status AS reservation_status FROM abc_private.participant_abc_cycle_state s
        JOIN abc_private.participant_abc_inventory_reservations r ON r.cycle_id=s.cycle_id WHERE s.cycle_id=$1`,[settlementCycle.cycleId]);
    assert.equal(stillSubmitted.rows[0]?.status,"RETURN_SUBMITTED");
    assert.equal(stillSubmitted.rows[0]?.reservation_status,"ACTIVE");
    await recordFinalizedParticipantAbcReturn({pool,cycleId:settlementCycle.cycleId,transactionHash:returnHash,logIndex:5,
      blockNumber:125n,blockTimestamp:new Date(expiry.getTime()+1000),actualAmountAbcAtomic:returnAmount});
    await recordFinalizedParticipantAbcReturn({pool,cycleId:settlementCycle.cycleId,transactionHash:returnHash,logIndex:5,
      blockNumber:125n,blockTimestamp:new Date(expiry.getTime()+1000),actualAmountAbcAtomic:returnAmount});
    const settled=await pool.query<{status:string;reservation_status:string}>(
      `SELECT s.status,r.status AS reservation_status FROM abc_private.participant_abc_cycle_state s
        JOIN abc_private.participant_abc_inventory_reservations r ON r.cycle_id=s.cycle_id
       WHERE s.cycle_id=$1`,[settlementCycle.cycleId]);
    assert.equal(settled.rows[0]?.status,"SETTLED");
    assert.equal(settled.rows[0]?.reservation_status,"CONSUMED");

    const saleHash=hash();
    await recordFinalizedParticipantAbcSale({
      pool,cycleId:settlementCycle.cycleId,walletAddress:participantWallet,
      transactionHash:saleHash,saleLogIndex:8,abcSpentAtomic:returnAmount,
      usdGReceivedAtomic:150n,executionCostUsdGAtomic:10n,
      blockNumber:126n,blockTimestamp:new Date(expiry.getTime()+2_000),
    });
    await pool.query(
      "UPDATE abc_private.participant_abc_cycle_state SET sale_usdg_received_atomic=100,sale_execution_cost_usdg_atomic=10 WHERE cycle_id=$1",
      [settlementCycle.cycleId],
    );
    const unprofitableReferral=await accrueSettledAbcReturnReferralReward(pool,settlementCycle.cycleId);
    assert.equal(unprofitableReferral.accrued,false);
    const noIneligibleReward=await pool.query<{count:string}>(
      "SELECT count(*)::text AS count FROM abc_private.referral_rewards WHERE participant_cycle_id=$1",
      [settlementCycle.cycleId],
    );
    assert.equal(noIneligibleReward.rows[0]?.count,"0");
    await pool.query(
      "UPDATE abc_private.participant_abc_cycle_state SET sale_usdg_received_atomic=150,sale_execution_cost_usdg_atomic=10 WHERE cycle_id=$1",
      [settlementCycle.cycleId],
    );
    const referral=await accrueSettledAbcReturnReferralReward(pool,settlementCycle.cycleId);
    assert.equal(referral.accrued,true);
    assert.equal(referral.rewardUsdGAtomic,4n);
    const referralRows=await pool.query<{rewards:string;ledger:string;realized:string}>(
      `SELECT
        (SELECT count(*)::text FROM abc_private.referral_rewards WHERE participant_cycle_id=$1) AS rewards,
        (SELECT count(*)::text FROM abc_private.referral_ledger WHERE referrer_trader_id=$2 AND event_type='REWARD_ACCRUAL') AS ledger,
        (SELECT realized_additional_return_usdg_atomic::text FROM abc_private.referral_rewards WHERE participant_cycle_id=$1) AS realized`,
      [settlementCycle.cycleId,referrerTraderId],
    );
    assert.equal(referralRows.rows[0]?.rewards,"1");
    assert.equal(referralRows.rows[0]?.ledger,"1");
    assert.equal(referralRows.rows[0]?.realized,"40");
    const duplicateReferral=await accrueSettledAbcReturnReferralReward(pool,settlementCycle.cycleId);
    assert.equal(duplicateReferral.accrued,false);
    const referralCount=await pool.query<{count:string}>(
      "SELECT count(*)::text AS count FROM abc_private.referral_rewards WHERE participant_cycle_id=$1",
      [settlementCycle.cycleId],
    );
    assert.equal(referralCount.rows[0]?.count,"1");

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

    // Early cancellation before any deposit closes the holding cycle without creating custody.
    const earlyWallet="0x"+randomBytes(20).toString("hex");
    const earlyCycle=await createCycle(earlyWallet,now);createdIds.push(earlyCycle);
    await createAbcParticipantCycle({pool,cycleId:earlyCycle.cycleId,walletAddress:earlyWallet,waitMs:3_700_000,now});
    const early=await requestAbcCycleCancellation(pool,earlyCycle.cycleId,earlyWallet,now);
    assert.equal(early.status,"CANCELLED");
    assert.equal(early.refundAmountAbcAtomic,null);

    // A deposit finalized after expiry must be rejected and its transaction rolled back.
    const expiredWallet="0x"+randomBytes(20).toString("hex");
    const expiredCycle=await createCycle(expiredWallet,now);createdIds.push(expiredCycle);
    await createAbcParticipantCycle({pool,cycleId:expiredCycle.cycleId,walletAddress:expiredWallet,waitMs:3_700_000,now});
    const lateExpiry=new Date(now.getTime()-1000);
    await pool.query(
      `UPDATE abc_private.participant_abc_cycle_state
          SET status='DEPOSIT_REQUESTED',created_at=$2,expires_at=$3,deposit_requested_at=$4
        WHERE cycle_id=$1`,
      [expiredCycle.cycleId,new Date(lateExpiry.getTime()-3_700_000),lateExpiry,new Date(lateExpiry.getTime()-60_000)]);
    await assert.rejects(recordFinalizedParticipantAbcDeposit({
      pool,cycleId:expiredCycle.cycleId,walletAddress:expiredWallet,amountAbcAtomic:10n,
      transactionHash:hash(),logIndex:1,blockNumber:130n,blockTimestamp:new Date(lateExpiry.getTime()+1),
    }),/ABC_DEPOSIT_EXPIRED/);
    const expiredCheck=await pool.query<{status:string;ledger_count:string}>(
      `SELECT s.status,(SELECT count(*)::text FROM abc_private.treasury_abc_inventory_ledger l WHERE l.cycle_id=s.cycle_id) ledger_count
         FROM abc_private.participant_abc_cycle_state s WHERE s.cycle_id=$1`,[expiredCycle.cycleId]);
    assert.equal(expiredCheck.rows[0]?.status,"DEPOSIT_REQUESTED");
    assert.equal(expiredCheck.rows[0]?.ledger_count,"0");

    // An otherwise valid expired deposit cannot reserve more ABC than verified Treasury inventory.
    const poorWallet="0x"+randomBytes(20).toString("hex");
    const poorCycle=await createCycle(poorWallet,now);createdIds.push(poorCycle);
    const poorExpiry=await createAbcParticipantCycle({pool,cycleId:poorCycle.cycleId,walletAddress:poorWallet,waitMs:3_700_000,now});
    await requestDueAbcDeposits(pool,100,new Date(poorExpiry.getTime()-3_600_000));
    const poorDepositHash=hash();
    await recordFinalizedParticipantAbcDeposit({pool,cycleId:poorCycle.cycleId,walletAddress:poorWallet,
      amountAbcAtomic:100n,transactionHash:poorDepositHash,logIndex:1,blockNumber:131n,blockTimestamp:new Date(now.getTime()+1)});
    await pool.query("UPDATE abc_private.participant_abc_cycle_state SET created_at=$2,expires_at=$3,deposit_requested_at=$4 WHERE cycle_id=$1",
      [poorCycle.cycleId,new Date(now.getTime()-3_700_000),new Date(now.getTime()-1),new Date(now.getTime()-60_000)]);
    await assert.rejects(reserveTreasuryAbcInventory({pool,cycleId:poorCycle.cycleId,returnAmountAbcAtomic:10n**30n,now:new Date()}),
      /INSUFFICIENT_VERIFIED_TREASURY_ABC/);
    const poorCheck=await pool.query<{status:string;reservations:string}>(
      `SELECT s.status,(SELECT count(*)::text FROM abc_private.participant_abc_inventory_reservations r WHERE r.cycle_id=s.cycle_id) reservations
         FROM abc_private.participant_abc_cycle_state s WHERE s.cycle_id=$1`,[poorCycle.cycleId]);
    assert.equal(poorCheck.rows[0]?.status,"DEPOSIT_VERIFIED");
    assert.equal(poorCheck.rows[0]?.reservations,"0");
  } finally {
    await pool.query("DELETE FROM abc_private.referral_ledger WHERE referrer_trader_id=$1",[referrerTraderId]).catch(()=>{});
    await pool.query("DELETE FROM abc_private.referral_rewards WHERE participant_cycle_id=$1",[settlementCycle.cycleId]).catch(()=>{});
    for(const item of createdIds){
      await pool.query("DELETE FROM abc_private.treasury_abc_inventory_ledger WHERE cycle_id=$1 OR buyback_cycle_id=$1",[item.cycleId]);
      await pool.query("DELETE FROM abc_private.participant_abc_inventory_reservations WHERE cycle_id=$1",[item.cycleId]);
      await pool.query("DELETE FROM abc_private.participant_abc_cycle_state WHERE cycle_id=$1",[item.cycleId]);
      await pool.query("DELETE FROM abc_private.participant_cycle_market_buybacks WHERE cycle_id=$1",[item.cycleId]);
      await pool.query("DELETE FROM abc_private.participant_cycles WHERE id=$1",[item.cycleId]);
      await pool.query("DELETE FROM abc_private.traders WHERE id=$1",[item.traderId]);
    }
    await pool.query("DELETE FROM abc_private.traders WHERE id=$1",[referrerTraderId]);
  }
});
