import test from "node:test";
import assert from "node:assert/strict";
import { processDueAbcReturnQuotes } from "./abc-return-quote-worker.js";
import type { SqlPool } from "./quote-issuer.js";
import type { TrustedCycleQuoteEvidence, TrustedCycleQuoteProvider, QuoteMarketConfiguration } from "./participant-quote-api.js";
import { ABC_PONS_V4_MARKET as market } from "./abc-pons-v4-market.js";

const cycleId="00000000-0000-4000-8000-000000000201";
const wallet="0x0000000000000000000000000000000000000201";
const config:QuoteMarketConfiguration={chainId:4663,protocolVersion:"UNISWAP_V4_PONS_HOOK",poolType:"UNISWAP_V4_SINGLETON",
 tokenAddress:market.tokenAddress,poolAddress:market.poolManagerAddress,poolId:market.poolId,hookAddress:market.hookAddress,
 quoteAssetAddress:market.quoteAssetAddress,tokenDecimals:18,quoteAssetDecimals:6};
function evidence(target:bigint,amount:bigint,now:number):TrustedCycleQuoteEvidence{
 return {source:"PONS_FAMILY",chainId:4663,protocolVersion:"UNISWAP_V4_PONS_HOOK",poolType:"UNISWAP_V4_SINGLETON",
  tokenAddress:market.tokenAddress,poolAddress:market.poolManagerAddress,poolId:market.poolId,hookAddress:market.hookAddress,
  quoteAssetAddress:market.quoteAssetAddress,tokenDecimals:18,quoteAssetDecimals:6,inputUsdGAtomic:target,
  expectedAbcOutputAtomic:amount,minimumAbcOutputAtomic:amount-1n,expectedUsdGReturnAtomic:target+500000n,
  minimumUsdGReturnAtomic:target+400000n,executionCostsUsdGAtomic:100000n,priceImpactBps:50n,
  availableDepthUsdGAtomic:target*3n,observedAtMs:now,expiresAtMs:now+4000,poolIdentityVerified:true,
  hookFeeConfiguration:{creatorTaxBps:200,protocolFeeShareBps:3000,hookFeeBps:100,creatorFeeBps:270,
   protocolFeeBps:30,buybackBurnBps:5000,maxInternalPriceImpactBps:300,buybackEnabled:false,buybackVestingSeconds:157680000n},
  executionCostEvidence:{gasUnits:"150000",gasPriceWei:"1000000000",ethUsdAnswer:"200000000000",usdgUsdAnswer:"100000000",safetyMultiplier:"2"}};
}

test("due ABC return cycles obtain a fresh trusted quote and reserve exact ABC inventory",async()=>{
 const now=Date.now();const sql:string[]=[];const updates:unknown[][]=[];let reserved:string|null=null;let quoteEvidence:unknown;
 const pool={connect:async()=>({query:async<Row=Record<string,unknown>>(q:string,values:readonly unknown[]=[]):Promise<{rows:Row[];rowCount:number}>=>{
  sql.push(q);
  if(q.includes("SELECT s.cycle_id::text"))return{rows:[{cycle_id:cycleId,wallet_address:wallet,expires_at:new Date(now-1),
   created_at:new Date(now-3_600_001),selected_wait_ms:3_600_000,deposit_amount_abc_atomic:"1000000000000000000",
   purchase_cost_usdg_atomic:"50000000"}] as Row[],rowCount:1};
  if(q.includes("SELECT status,deposit_amount_abc_atomic::text,expires_at"))return{rows:[{status:"DEPOSIT_VERIFIED",
   deposit_amount_abc_atomic:"1000000000000000000",expires_at:new Date(now-1)}] as Row[],rowCount:1};
  if(q.includes("SELECT COALESCE(sum(amount_abc_atomic)"))return{rows:[{credits:"5000000000000000000",debits:"0",reserved:"0"}] as Row[],rowCount:1};
  if(q.includes("INSERT INTO abc_private.participant_abc_inventory_reservations")){reserved=String(values[1]);return{rows:[],rowCount:1};}
  if(q.includes("UPDATE abc_private.participant_abc_cycle_state SET status=$6")){updates.push([...values]);quoteEvidence=JSON.parse(String(values[4]));return{rows:[],rowCount:1};}
  return{rows:[],rowCount:1};
 },release:()=>{}})} as unknown as SqlPool;
 const provider:TrustedCycleQuoteProvider={readCycleEvidence:async(_c,_target,_wallet,amount)=>evidence(_target,amount??1n,now)};
 const result=await processDueAbcReturnQuotes({pool,provider,configuration:config,now:()=>now});
 assert.equal(result.queued,1);assert.equal(result.failed,0);assert.ok(reserved);assert.ok(BigInt(reserved!)>1_000_000_000_000_000_000n);
 assert.equal((quoteEvidence as {source:string}).source,"PONS_FAMILY");
 assert.ok(sql.some(q=>q.includes("UPDATE abc_private.participant_abc_cycle_state SET status=$6")));
 assert.equal(updates[0]?.[5],"RETURN_QUEUED");
});

test("ABC return quote worker increases the ABC amount until conservative net sellback covers the promised return",async()=>{
 const now=Date.now();const calls:bigint[]=[];let reserved:string|null=null;
 const pool={connect:async()=>({query:async<Row=Record<string,unknown>>(q:string,values:readonly unknown[]=[]):Promise<{rows:Row[];rowCount:number}>=>{
  if(q.includes("SELECT s.cycle_id::text"))return{rows:[{cycle_id:cycleId,wallet_address:wallet,expires_at:new Date(now-1),
   created_at:new Date(now-3_600_001),selected_wait_ms:3_600_000,deposit_amount_abc_atomic:"1000000000000000000",
   purchase_cost_usdg_atomic:"50000000"}] as Row[],rowCount:1};
  if(q.includes("SELECT status,deposit_amount_abc_atomic::text,expires_at"))return{rows:[{status:"DEPOSIT_VERIFIED",
   deposit_amount_abc_atomic:"1000000000000000000",expires_at:new Date(now-1)}] as Row[],rowCount:1};
  if(q.includes("SELECT COALESCE(sum(amount_abc_atomic)"))return{rows:[{credits:"5000000000000000000",debits:"0",reserved:"0"}] as Row[],rowCount:1};
  if(q.includes("INSERT INTO abc_private.participant_abc_inventory_reservations")){reserved=String(values[1]);return{rows:[],rowCount:1};}
  return{rows:[],rowCount:1};
 },release:()=>{}})} as unknown as SqlPool;
 const provider:TrustedCycleQuoteProvider={readCycleEvidence:async(_c,target,_wallet,amount)=>{
  const requested=amount??1n;calls.push(requested);
  const quote=evidence(target,requested,now);
  if(calls.length===1)return {...quote,expectedUsdGReturnAtomic:target+150_000n,minimumUsdGReturnAtomic:target+50_000n};
  return quote;
 }};
 const result=await processDueAbcReturnQuotes({pool,provider,configuration:config,now:()=>now});
 assert.equal(result.queued,1);assert.equal(result.failed,0);
 assert.equal(calls.length,2);assert.ok(calls[1]!>calls[0]!);
 assert.equal(reserved,calls[1]!.toString());
});

test("ABC return quote worker skips cycles when verified return-wallet inventory is insufficient",async()=>{
 const now=Date.now();
 const pool={connect:async()=>({query:async<Row=Record<string,unknown>>(q:string):Promise<{rows:Row[];rowCount:number}>=>{
  if(q.includes("SELECT s.cycle_id::text"))return{rows:[{cycle_id:cycleId,wallet_address:wallet,expires_at:new Date(now-1),
   created_at:new Date(now-3_600_001),selected_wait_ms:3_600_000,deposit_amount_abc_atomic:"1000000000000000000",
   purchase_cost_usdg_atomic:"50000000"}] as Row[],rowCount:1};
  if(q.includes("SELECT status,deposit_amount_abc_atomic::text,expires_at"))return{rows:[{status:"DEPOSIT_VERIFIED",
   deposit_amount_abc_atomic:"1000000000000000000",expires_at:new Date(now-1)}] as Row[],rowCount:1};
  if(q.includes("SELECT COALESCE(sum(amount_abc_atomic)"))return{rows:[{credits:"1",debits:"0",reserved:"0"}] as Row[],rowCount:1};
  return{rows:[],rowCount:1};
 },release:()=>{}})} as unknown as SqlPool;
 const provider:TrustedCycleQuoteProvider={readCycleEvidence:async(_c,target,_,amount)=>evidence(target,amount??1n,now)};
 const result=await processDueAbcReturnQuotes({pool,provider,configuration:config,now:()=>now});
 assert.equal(result.queued,0);assert.equal(result.skipped,1);assert.equal(result.failed,0);
});
