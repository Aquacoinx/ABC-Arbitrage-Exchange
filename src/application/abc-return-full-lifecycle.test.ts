import test from "node:test";
import assert from "node:assert/strict";
import { scanManualAbcReturnWalletFunding } from "./manual-abc-return-funding-worker.js";
import { markAbcReturnSubmitted, recordFinalizedParticipantAbcReturn, recordFinalizedParticipantAbcSale } from "./abc-inventory-lifecycle.js";
import { processDueAbcReturnQuotes } from "./abc-return-quote-worker.js";
import type { TrustedCycleQuoteEvidence, TrustedCycleQuoteProvider, QuoteMarketConfiguration } from "./participant-quote-api.js";
import { ABC_PONS_V4_MARKET as market } from "./abc-pons-v4-market.js";
import type { SqlPool } from "./quote-issuer.js";

const topic="0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
const word=(n:bigint)=>n.toString(16).padStart(64,"0");
const cycleId="00000000-0000-4000-8000-000000000901";
const participant="0x0000000000000000000000000000000000000901";
const fundingHash="0x"+"91".repeat(32),returnHash="0x"+"92".repeat(32);
const quoteConfig:QuoteMarketConfiguration={chainId:4663,protocolVersion:"UNISWAP_V4_PONS_HOOK",poolType:"UNISWAP_V4_SINGLETON",
 tokenAddress:market.tokenAddress,poolAddress:market.poolManagerAddress,poolId:market.poolId,hookAddress:market.hookAddress,
 quoteAssetAddress:market.quoteAssetAddress,tokenDecimals:18,quoteAssetDecimals:6};
function quoteEvidence(target:bigint,amount:bigint,now:number):TrustedCycleQuoteEvidence{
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

test("integrated quote -> ABC reservation -> submitted ABC return -> finalized receipt -> participant sale",async()=>{
 const now=Date.now();
 let cursor="0",credits=0n,reserved=0n,status="DEPOSIT_VERIFIED",returnHashStored:string|null=null,returnBlock="0",saleStored=false;
 let returnAmount="0",reservationStatus="NONE";
 const fundingLog={address:market.tokenAddress,topics:[topic,
   "0x"+"0000000000000000000000000000000000000902".slice(2).padStart(64,"0"),
   "0x"+market.marketBuybackWallet.slice(2).padStart(64,"0")],
   data:"0x"+word(900n),transactionHash:fundingHash,logIndex:"0x1",blockNumber:"0x50"};
 const pool={connect:async()=>({query:async<Row=Record<string,unknown>>(sql:string,values:readonly unknown[]=[]):Promise<{rows:Row[];rowCount:number}>=>{
   if(sql.includes("SELECT s.cycle_id::text"))return{rows:[{cycle_id:cycleId,wallet_address:participant,expires_at:new Date(now-1),
     created_at:new Date(now-3_600_001),selected_wait_ms:3_600_000,deposit_amount_abc_atomic:"800",
     purchase_cost_usdg_atomic:"50000000"}] as Row[],rowCount:1};
   if(sql.includes("SELECT last_scanned_block::text"))return{rows:[{last_scanned_block:cursor}] as Row[],rowCount:1};
   if(sql.includes("INSERT INTO abc_private.treasury_abc_inventory_ledger")){
     if(sql.includes("MANUAL_RETURN_WALLET_FUNDING")){credits+=BigInt(String(values[1]));return{rows:[],rowCount:1};}
     if(sql.includes("PARTICIPANT_RETURN"))return{rows:[],rowCount:1};
   }
   if(sql.includes("UPDATE abc_private.treasury_abc_funding_scan_cursor")){cursor=String(values[0]);return{rows:[],rowCount:1};}
   if(sql.includes("SELECT status,deposit_amount_abc_atomic::text,expires_at"))
     return{rows:[{status,deposit_amount_abc_atomic:"800",expires_at:new Date(0)}] as Row[],rowCount:1};
   if(sql.includes("SELECT COALESCE(sum(amount_abc_atomic)"))
     return{rows:[{credits:credits.toString(),debits:"0",reserved:reserved.toString()}] as Row[],rowCount:1};
   if(sql.includes("INSERT INTO abc_private.participant_abc_inventory_reservations")){
     returnAmount=String(values[1]);reserved=BigInt(returnAmount);reservationStatus="ACTIVE";return{rows:[],rowCount:1};
   }
   if(sql.includes("UPDATE abc_private.participant_abc_cycle_state SET status=$6")){
     status=String(values[5]);returnAmount=String(values[1]);return{rows:[],rowCount:1};
   }
   if(sql.includes("SELECT status,wallet_address FROM abc_private.participant_abc_cycle_state"))
     return{rows:[{status,wallet_address:participant}] as Row[],rowCount:1};
   if(sql.includes("UPDATE abc_private.participant_abc_cycle_state SET status=$2,return_transaction_hash=$3")){
     status=String(values[1]);returnHashStored=String(values[2]);return{rows:[],rowCount:1};
   }
   if(sql.includes("SELECT status,wallet_address,deposit_amount_abc_atomic::text,return_amount_abc_atomic::text,return_transaction_hash,return_log_index"))
     return{rows:[{status,wallet_address:participant,deposit_amount_abc_atomic:"800",return_amount_abc_atomic:returnAmount,
       return_transaction_hash:returnHashStored,return_log_index:null}] as Row[],rowCount:1};
   if(sql.includes("UPDATE abc_private.participant_abc_inventory_reservations SET status='CONSUMED'")){
     reservationStatus="CONSUMED";reserved=0n;return{rows:[],rowCount:1};
   }
   if(sql.includes("UPDATE abc_private.participant_abc_cycle_state SET status=$2,return_log_index=$3")){
     status=String(values[1]);returnBlock=String(values[3]);return{rows:[],rowCount:1};
   }
   if(sql.includes("SELECT status,lower(wallet_address) AS wallet_address,return_amount_abc_atomic::text,return_block_number::text"))
     return{rows:[{status,wallet_address:participant,return_amount_abc_atomic:returnAmount,return_block_number:returnBlock}] as Row[],rowCount:1};
   if(sql.includes("UPDATE abc_private.participant_abc_cycle_state")&&sql.includes("sale_transaction_hash=$2")){
     saleStored=true;return{rows:[],rowCount:1};
   }
   return{rows:[],rowCount:1};
  },release:()=>{}})} as unknown as SqlPool;
 const rpc=async(method:string,params?:readonly unknown[])=>{
   if(method==="eth_chainId")return "0x1237";
   if(method==="eth_blockNumber")return "0x64";
   if(method==="eth_getLogs")return [fundingLog];
   if(method==="eth_getTransactionReceipt"){
     const requestedHash=params?.[0];
     if(String(requestedHash).toLowerCase()===market.tokenLaunchTransactionHash.toLowerCase())return{
       status:"0x1",blockNumber:"0x10",transactionHash:market.tokenLaunchTransactionHash,
       logs:[{address:market.tokenAddress,topics:[topic,"0x"+"0".repeat(64),
         "0x"+market.centralWallet.slice(2).padStart(64,"0")],data:"0x"+word(1_000_000_000n)}],
     };
     if(String(requestedHash).toLowerCase()===fundingHash.toLowerCase())return{
       status:"0x1",blockNumber:"0x50",transactionHash:fundingHash,
       logs:[{...fundingLog,transactionHash:fundingHash,logIndex:"0x1",blockNumber:"0x50"}],
     };
     return null;
   }
   if(method==="eth_getBlockByNumber")return{timestamp:"0x65"};
   throw new Error("Unexpected RPC "+method);
 };
 const scan=await scanManualAbcReturnWalletFunding({pool,rpc:rpc as never,confirmations:1});
 assert.equal(scan.credited,1);assert.equal(credits,900n);
 const provider:TrustedCycleQuoteProvider={readCycleEvidence:async(_configuration,target,_wallet,amount)=>quoteEvidence(target,amount??1n,now)};
 const quote=await processDueAbcReturnQuotes({pool,provider,configuration:quoteConfig,now:()=>now});
 assert.equal(quote.scanned,1);assert.equal(quote.queued,1);assert.equal(quote.failed,0);
 assert.ok(BigInt(returnAmount)>800n);assert.equal(status,"RETURN_QUEUED");
 await markAbcReturnSubmitted({pool,cycleId,transactionHash:returnHash});
 assert.equal(status,"RETURN_SUBMITTED");
 await recordFinalizedParticipantAbcReturn({pool,cycleId,transactionHash:returnHash,logIndex:7,
   blockNumber:90n,blockTimestamp:new Date(90_000),actualAmountAbcAtomic:BigInt(returnAmount)});
 assert.equal(status,"SETTLED");assert.equal(reservationStatus,"CONSUMED");assert.equal(reserved,0n);
 await recordFinalizedParticipantAbcSale({pool,cycleId,walletAddress:participant,transactionHash:"0x"+"93".repeat(32),
   saleLogIndex:12,abcSpentAtomic:BigInt(returnAmount),usdGReceivedAtomic:55_000_000n,executionCostUsdGAtomic:100_000n,
   blockNumber:91n,blockTimestamp:new Date(91_000)});
 assert.equal(saleStored,true);
});
