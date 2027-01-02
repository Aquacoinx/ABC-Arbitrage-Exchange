import test from "node:test";
import assert from "node:assert/strict";
import { accrueSettledAbcReturnReferralReward } from "./abc-return-referral-accounting.js";
import type { SqlClient, SqlPool } from "./quote-issuer.js";

const cycleId="00000000-0000-4000-8000-000000000101";
const referrerId="00000000-0000-4000-8000-000000000102";
const traderId="00000000-0000-4000-8000-000000000103";

function fixture(options:{referrer?:string|null;status?:string;rewardInserted?:boolean;saleVerified?:boolean}={}){
 const statements:string[]=[];
 const pool:SqlPool={connect:async()=>{
  const client:SqlClient={
   query:async<Row=Record<string,unknown>>(sql:string)=>{
    statements.push(sql);
    if(sql.includes("FROM abc_private.participant_abc_cycle_state s")){
     return {rows:[{id:cycleId,trader_id:traderId,referrer_trader_id:options.referrer===undefined?referrerId:options.referrer,
      status:options.status??"SETTLED",return_transaction_hash:"0x"+"a".repeat(64),settled_at:new Date(),
      sale_transaction_hash:options.saleVerified===false?null:"0x"+"b".repeat(64),
      sale_verified_at:options.saleVerified===false?null:new Date(),
      sale_usdg_received_atomic:options.saleVerified===false?null:"53000000",
      sale_execution_cost_usdg_atomic:options.saleVerified===false?null:"100000",
      purchase_cost_usdg_atomic:"50000000",purchase_execution_cost_usdg_atomic:"100000"}] as Row[],rowCount:1};
    }
    if(sql.includes("INSERT INTO abc_private.referral_rewards")){
     return {rows:options.rewardInserted===false?[] as Row[]:[{id:"00000000-0000-4000-8000-000000000104",reward_usdg_atomic:"280000"}] as Row[],
      rowCount:options.rewardInserted===false?0:1};
    }
    return {rows:[] as Row[],rowCount:1};
   },
   release:()=>{},
  };return client;
 }};
 return{pool,statements};
}

test("ABC return referral accrues 10% only after finalized ABC settlement",async()=>{
 const f=fixture();
 const result=await accrueSettledAbcReturnReferralReward(f.pool,cycleId);
 assert.equal(result.accrued,true);
 assert.equal(result.rewardUsdGAtomic,280000n);
 assert.ok(f.statements.some(s=>s.includes("INSERT INTO abc_private.referral_ledger")));
});

test("ABC return referral is idempotent",async()=>{
 const f=fixture({rewardInserted:false});
 const result=await accrueSettledAbcReturnReferralReward(f.pool,cycleId);
 assert.equal(result.accrued,false);
 assert.equal(f.statements.some(s=>s.includes("INSERT INTO abc_private.referral_ledger")),false);
});

test("ABC return referral rejects an unsettled or unfinalized cycle",async()=>{
 const f=fixture({status:"RETURN_SUBMITTED"});
 await assert.rejects(accrueSettledAbcReturnReferralReward(f.pool,cycleId),/FINALIZED_RETURN_SETTLEMENT/);
});

test("ABC return referral does nothing for an un-referred participant",async()=>{
 const f=fixture({referrer:null});
 const result=await accrueSettledAbcReturnReferralReward(f.pool,cycleId);
 assert.equal(result.accrued,false);
});

test("ABC referral never uses quote evidence when no finalized participant sale is verified",async()=>{
 const f=fixture({saleVerified:false});
 await assert.rejects(accrueSettledAbcReturnReferralReward(f.pool,cycleId),/VERIFIED_PARTICIPANT_SALE/);
 assert.equal(f.statements.some(s=>s.includes("INSERT INTO abc_private.referral_rewards")),false);
});
