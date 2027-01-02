import type { SqlPool } from "./quote-issuer.js";


const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/**
 * ABC-cycle referral accrual is only triggered after the dedicated return-wallet
 * transfer is finalized, the cycle is SETTLED, and the participant's subsequent
 * Pons ABC-to-USDG sale is independently verified. Only actual sale proceeds
 * less purchase and sale execution costs count as realized profit.
 */
export async function accrueSettledAbcReturnReferralReward(pool:SqlPool,cycleId:string):Promise<{
 accrued:boolean;rewardId:string|null;rewardUsdGAtomic:bigint;
}>{
 if(!UUID.test(cycleId))throw new Error("VALID_ABC_CYCLE_ID_REQUIRED");
 const client=await pool.connect();let open=false;
 try{
  await client.query("BEGIN ISOLATION LEVEL READ COMMITTED");open=true;
  const result=await client.query<{
   id:string;trader_id:string;referrer_trader_id:string|null;status:string;
   return_transaction_hash:string|null;settled_at:Date|null;
   sale_transaction_hash:string|null;sale_verified_at:Date|null;sale_usdg_received_atomic:string|null;
   sale_execution_cost_usdg_atomic:string|null;purchase_cost_usdg_atomic:string;purchase_execution_cost_usdg_atomic:string|null;
  }>(`SELECT s.cycle_id::text AS id,c.trader_id,t.referred_by_trader_id AS referrer_trader_id,
            s.status,s.return_transaction_hash,s.settled_at,s.sale_transaction_hash,s.sale_verified_at,
            s.sale_usdg_received_atomic::text,s.sale_execution_cost_usdg_atomic::text,
            c.purchase_cost_usdg_atomic::text,c.purchase_execution_cost_usdg_atomic::text
       FROM abc_private.participant_abc_cycle_state s
       JOIN abc_private.participant_cycles c ON c.id=s.cycle_id
       JOIN abc_private.traders t ON t.id=c.trader_id
      WHERE s.cycle_id=$1 FOR UPDATE OF s,t`,[cycleId]);
  const cycle=result.rows[0];
  if(!cycle||cycle.status!=="SETTLED"||!cycle.return_transaction_hash||!cycle.settled_at)
   throw new Error("ABC_REFERRAL_REQUIRES_FINALIZED_RETURN_SETTLEMENT");
  if(!cycle.referrer_trader_id||cycle.referrer_trader_id===cycle.trader_id){
   await client.query("COMMIT");open=false;return{accrued:false,rewardId:null,rewardUsdGAtomic:0n};
  }
  if(!cycle.sale_transaction_hash||!cycle.sale_verified_at||!cycle.sale_usdg_received_atomic||!cycle.sale_execution_cost_usdg_atomic)
   throw new Error("ABC_REFERRAL_REQUIRES_VERIFIED_PARTICIPANT_SALE");
  const saleProceeds=BigInt(cycle.sale_usdg_received_atomic);
  const saleCosts=BigInt(cycle.sale_execution_cost_usdg_atomic);
  const purchase=BigInt(cycle.purchase_cost_usdg_atomic);
  const purchaseCosts=BigInt(cycle.purchase_execution_cost_usdg_atomic??"0");
  if(saleProceeds<=0n||saleCosts<0n||purchase<=0n||purchaseCosts<0n)
   throw new Error("ABC_REFERRAL_VERIFIED_SALE_EVIDENCE_INCOMPLETE");
  const realized=saleProceeds-purchase-saleCosts-purchaseCosts;
  if(realized<=0n){await client.query("COMMIT");open=false;return{accrued:false,rewardId:null,rewardUsdGAtomic:0n};}
  const reward=realized/10n;
  if(reward<=0n){await client.query("COMMIT");open=false;return{accrued:false,rewardId:null,rewardUsdGAtomic:0n};}
  const inserted=await client.query<{id:string;reward_usdg_atomic:string}>(
   `INSERT INTO abc_private.referral_rewards
     (participant_cycle_id,referrer_trader_id,referred_trader_id,
      realized_additional_return_usdg_atomic,reward_usdg_atomic,reward_bps)
    VALUES($1,$2,$3,$4,$5,1000)
    ON CONFLICT(participant_cycle_id) DO NOTHING
    RETURNING id,reward_usdg_atomic::text`,
   [cycle.id,cycle.referrer_trader_id,cycle.trader_id,realized.toString(),reward.toString()]);
  const saved=inserted.rows[0];
  if(!saved){await client.query("COMMIT");open=false;return{accrued:false,rewardId:null,rewardUsdGAtomic:0n};}
  await client.query(
   `INSERT INTO abc_private.referral_ledger
     (referrer_trader_id,event_type,delta_usdg_atomic,reward_id,idempotency_key)
    VALUES($1,'REWARD_ACCRUAL',$2,$3,$4)`,
   [cycle.referrer_trader_id,reward.toString(),saved.id,"abc-return-referral:"+cycle.id]);
  await client.query("COMMIT");open=false;
  return{accrued:true,rewardId:saved.id,rewardUsdGAtomic:BigInt(saved.reward_usdg_atomic)};
 }catch(error){if(open){try{await client.query("ROLLBACK");}catch{}}throw error;}
 finally{client.release();}
}

export async function retryUnaccruedAbcReturnReferralRewards(pool:SqlPool,limit=100):Promise<{
 scanned:number;accrued:number;skipped:number;failed:number;
}>{
 if(!Number.isSafeInteger(limit)||limit<1||limit>500)throw new Error("INVALID_ABC_REFERRAL_RETRY_BATCH");
 const client=await pool.connect();let ids:string[];
 try{
  const r=await client.query<{id:string}>(
   `SELECT s.cycle_id::text AS id
      FROM abc_private.participant_abc_cycle_state s
      JOIN abc_private.participant_cycles c ON c.id=s.cycle_id
      JOIN abc_private.traders t ON t.id=c.trader_id
     WHERE s.status='SETTLED' AND s.return_transaction_hash IS NOT NULL
       AND t.referred_by_trader_id IS NOT NULL AND t.referred_by_trader_id<>c.trader_id
       AND NULLIF(to_jsonb(s)->>'sale_verified_at','') IS NOT NULL
       AND NULLIF(to_jsonb(s)->>'sale_transaction_hash','') IS NOT NULL
       AND NOT EXISTS(SELECT 1 FROM abc_private.referral_rewards rr WHERE rr.participant_cycle_id=s.cycle_id)
     ORDER BY s.settled_at,s.cycle_id LIMIT $1`,[limit]);
  ids=r.rows.map(x=>x.id);
 }finally{client.release();}
 let accrued=0,skipped=0,failed=0;
 for(const id of ids){try{const r=await accrueSettledAbcReturnReferralReward(pool,id);if(r.accrued)accrued++;else skipped++;}
  catch{failed++;}}
 return{scanned:ids.length,accrued,skipped,failed};
}
