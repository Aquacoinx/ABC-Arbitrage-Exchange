import type { SqlPool } from "./quote-issuer.js";
import type { QuoteMarketConfiguration, TrustedCycleQuoteEvidence, TrustedCycleQuoteProvider } from "./participant-quote-api.js";
import { returnBpsForWait } from "../domain/dynamic-quote.js";
import { reserveTreasuryAbcInventory } from "./abc-inventory-lifecycle.js";

type DueCycle = { cycle_id:string; wallet_address:string; expires_at:Date; created_at:Date; selected_wait_ms:number|null; deposit_amount_abc_atomic:string; purchase_cost_usdg_atomic:string };
function trusted(e:TrustedCycleQuoteEvidence,c:QuoteMarketConfiguration,target:bigint,amount:bigint,now:number):boolean {
 const f=e.hookFeeConfiguration,x=e.executionCostEvidence;
 return e.source==="PONS_FAMILY"&&e.chainId===c.chainId&&e.protocolVersion===c.protocolVersion&&e.poolType===c.poolType&&
 e.tokenAddress.toLowerCase()===c.tokenAddress.toLowerCase()&&e.poolAddress.toLowerCase()===c.poolAddress.toLowerCase()&&
 e.poolId.toLowerCase()===c.poolId.toLowerCase()&&e.hookAddress.toLowerCase()===c.hookAddress.toLowerCase()&&
 e.quoteAssetAddress.toLowerCase()===c.quoteAssetAddress.toLowerCase()&&e.tokenDecimals===c.tokenDecimals&&e.quoteAssetDecimals===c.quoteAssetDecimals&&
 e.inputUsdGAtomic===target&&e.expectedAbcOutputAtomic===amount&&e.minimumAbcOutputAtomic>0n&&e.minimumAbcOutputAtomic<=amount&&
 e.minimumUsdGReturnAtomic>0n&&e.minimumUsdGReturnAtomic<=e.expectedUsdGReturnAtomic&&e.executionCostsUsdGAtomic>0n&&
 e.availableDepthUsdGAtomic>=target*2n&&e.priceImpactBps>=0n&&e.priceImpactBps<=300n&&e.poolIdentityVerified===true&&
 !!f&&f.creatorTaxBps===200&&f.protocolFeeShareBps===3000&&f.hookFeeBps===100&&f.creatorFeeBps===270&&
 f.protocolFeeBps===30&&f.buybackBurnBps===5000&&f.maxInternalPriceImpactBps===300&&f.buybackEnabled===false&&
 !!x&&BigInt(x.gasUnits??"0")>0n&&BigInt(x.gasPriceWei??"0")>0n&&BigInt(x.ethUsdAnswer??"0")>0n&&
 BigInt(x.usdgUsdAnswer??"0")>0n&&x.safetyMultiplier==="2"&&Number.isSafeInteger(e.observedAtMs)&&
 e.observedAtMs<=now&&now-e.observedAtMs<=5000&&Number.isSafeInteger(e.expiresAtMs)&&e.expiresAtMs>now;
}
function audit(e:TrustedCycleQuoteEvidence):Record<string,unknown>{
 return {source:e.source,chainId:e.chainId,protocolVersion:e.protocolVersion,poolType:e.poolType,
 tokenAddress:e.tokenAddress.toLowerCase(),poolAddress:e.poolAddress.toLowerCase(),poolId:e.poolId.toLowerCase(),
 hookAddress:e.hookAddress.toLowerCase(),quoteAssetAddress:e.quoteAssetAddress.toLowerCase(),
 tokenDecimals:e.tokenDecimals,quoteAssetDecimals:e.quoteAssetDecimals,inputUsdGAtomic:e.inputUsdGAtomic.toString(),
 expectedAbcOutputAtomic:e.expectedAbcOutputAtomic.toString(),minimumAbcOutputAtomic:e.minimumAbcOutputAtomic.toString(),
 expectedUsdGReturnAtomic:e.expectedUsdGReturnAtomic.toString(),minimumUsdGReturnAtomic:e.minimumUsdGReturnAtomic.toString(),
 executionCostsUsdGAtomic:e.executionCostsUsdGAtomic.toString(),priceImpactBps:e.priceImpactBps.toString(),
 availableDepthUsdGAtomic:e.availableDepthUsdGAtomic.toString(),observedAtMs:e.observedAtMs,expiresAtMs:e.expiresAtMs,
 poolIdentityVerified:e.poolIdentityVerified,
 hookFeeConfiguration:e.hookFeeConfiguration?{...e.hookFeeConfiguration,buybackVestingSeconds:e.hookFeeConfiguration.buybackVestingSeconds.toString()}:null,
 executionCostEvidence:e.executionCostEvidence??null};
}
export async function processDueAbcReturnQuotes(input:{
 pool:SqlPool;provider:TrustedCycleQuoteProvider;configuration:QuoteMarketConfiguration;limit?:number;now?:()=>number;
}):Promise<{scanned:number;queued:number;skipped:number;failed:number}>{
 const limit=input.limit??10;
 if(!Number.isSafeInteger(limit)||limit<1||limit>50)throw new Error("INVALID_ABC_RETURN_QUOTE_BATCH");
 const lock=await input.pool.connect();let held=false,scanned=0,queued=0,skipped=0,failed=0;
 try{
  await lock.query("SELECT pg_advisory_lock(hashtextextended('abc-participant-return-quote-reservations',0))");held=true;
  const due=await lock.query<DueCycle>(
   "SELECT s.cycle_id::text,s.wallet_address,s.expires_at,s.created_at,s.selected_wait_ms,s.deposit_amount_abc_atomic::text,c.purchase_cost_usdg_atomic::text "+
   "FROM abc_private.participant_abc_cycle_state s JOIN abc_private.participant_cycles c ON c.id=s.cycle_id "+
   "WHERE s.status='DEPOSIT_VERIFIED' AND s.expires_at<=clock_timestamp() AND s.deposit_amount_abc_atomic IS NOT NULL "+
   "AND c.purchase_cost_usdg_atomic>0 AND NOT EXISTS(SELECT 1 FROM abc_private.participant_abc_inventory_reservations r "+
   "WHERE r.cycle_id=s.cycle_id AND r.status='ACTIVE') ORDER BY s.expires_at,s.cycle_id LIMIT $1",[limit]);
  for(const row of due.rows){scanned++;try{
   const bps=returnBpsForWait(row.selected_wait_ms ?? row.expires_at.getTime()-row.created_at.getTime());
   const principal=BigInt(row.purchase_cost_usdg_atomic),deposit=BigInt(row.deposit_amount_abc_atomic);
   const target=(principal*(10000n+bps)+9999n)/10000n;
   if(principal<=0n||deposit<=0n||target<=principal)throw new Error("INVALID_VERIFIED_PARTICIPANT_CYCLE_ECONOMICS");
   let amount=deposit*target*10200n/(principal*10000n)+1n;if(amount<=deposit)amount=deposit+1n;
   let accepted:TrustedCycleQuoteEvidence|null=null;
   for(let i=0;i<8;i++){
    const evidence=await input.provider.readCycleEvidence(input.configuration,target,row.wallet_address,amount);
    if(!trusted(evidence,input.configuration,target,amount,(input.now??Date.now)()))throw new Error("ABC_RETURN_MARKET_EVIDENCE_FAILED_VALIDATION");
    const net=evidence.minimumUsdGReturnAtomic-evidence.executionCostsUsdGAtomic;
    if(net>=target){accepted=evidence;break;}
    if(net<=0n)throw new Error("ABC_RETURN_MARKET_NET_VALUE_NOT_POSITIVE");
    const next=(amount*target+net-1n)/net+1n;if(next<=amount)throw new Error("ABC_RETURN_QUOTE_ADJUSTMENT_STALLED");amount=next;
   }
   if(!accepted)throw new Error("ABC_RETURN_QUOTE_DID_NOT_REACH_REQUIRED_NET_RETURN");
   await reserveTreasuryAbcInventory({pool:input.pool,cycleId:row.cycle_id,returnAmountAbcAtomic:amount,
    now:new Date((input.now??Date.now)()),quoteEvidence:audit(accepted),targetUsdGAtomic:target,returnBps:bps});
   queued++;
  }catch(err){const msg=err instanceof Error?err.message:"ABC_RETURN_QUOTE_FAILED";
   if(/INSUFFICIENT_VERIFIED_TREASURY_ABC|ABC_SELECTED_EXPIRY_NOT_REACHED|ABC_DEPOSIT_NOT_VERIFIED/.test(msg))skipped++;
   else{failed++;console.warn(JSON.stringify({event:"ABC_RETURN_QUOTE_RESERVATION_FAILED",cycleId:row.cycle_id,reason:msg.slice(0,160)}));}
  }}
  return {scanned,queued,skipped,failed};
 }finally{if(held){try{await lock.query("SELECT pg_advisory_unlock(hashtextextended('abc-participant-return-quote-reservations',0))");}catch{}}lock.release();}
}
