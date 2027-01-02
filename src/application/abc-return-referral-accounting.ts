import type { SqlPool } from "./quote-issuer.js";

type ReferralEvidence = { minimumUsdGReturnAtomic?: unknown; executionCostsUsdGAtomic?: unknown };
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/**
 * ABC-cycle referral accrual is only triggered after the dedicated return-wallet
 * transfer is finalized and the ABC cycle is SETTLED. It uses the conservative
 * minimum USDG value stored with the accepted return quote, less purchase and
 * quoted execution costs. The referral ledger remains USDG-denominated.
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
   return_transaction_hash:string|null;settled_at:Date|null;return_quote_evidence:ReferralEvidence|null;
   purchase_cost_usdg_atomic:string;purchase_execution_cost_usdg_atomic:string|null;
  }>(`SELECT s.cycle_id::text AS id,c.trader_id,t.referred_by_trader_id AS referrer_trader_id,
            s.status,s.return_transaction_hash,s.settled_at,s.return_quote_evidence,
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
  const evidence=cycle.return_quote_evidence;
  const minValue=typeof evidence?.minimumUsdGReturnAtomic==="string"?BigInt(evidence.minimumUsdGReturnAtomic):0n;
  const costs=typeof evidence?.executionCostsUsdGAtomic==="string"?BigInt(evidence.executionCostsUsdGAtomic):0n;
  const purchase=BigInt(cycle.purchase_cost_usdg_atomic);
  const purchaseCosts=BigInt(cycle.purchase_execution_cost_usdg_atomic??"0");
  if(minValue<=0n||costs<0n)throw new Error("ABC_REFERRAL_QUOTE_EVIDENCE_INCOMPLETE");
  const realized=minValue-purchase-costs-purchaseCosts;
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
       AND s.return_quote_evidence IS NOT NULL
       AND NOT EXISTS(SELECT 1 FROM abc_private.referral_rewards rr WHERE rr.participant_cycle_id=s.cycle_id)
     ORDER BY s.settled_at,s.cycle_id LIMIT $1`,[limit]);
  ids=r.rows.map(x=>x.id);
 }finally{client.release();}
 let accrued=0,skipped=0,failed=0;
 for(const id of ids){try{const r=await accrueSettledAbcReturnReferralReward(pool,id);if(r.accrued)accrued++;else skipped++;}
  catch{failed++;}}
 return{scanned:ids.length,accrued,skipped,failed};
}
