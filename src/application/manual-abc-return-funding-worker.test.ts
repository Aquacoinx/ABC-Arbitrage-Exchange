import test from "node:test";
import assert from "node:assert/strict";
import { scanManualAbcReturnWalletFunding } from "./manual-abc-return-funding-worker.js";
import { ABC_PONS_V4_MARKET as market } from "./abc-pons-v4-market.js";
import type { SqlPool } from "./quote-issuer.js";

const transferTopic="0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
const word=(n:bigint)=>n.toString(16).padStart(64,"0");
const from="0x0000000000000000000000000000000000000123";
const txHash="0x"+"ab".repeat(32);

test("manual ABC funding scanner credits only finalized transfers to the dedicated return wallet",async()=>{
 const calls:string[]=[];let ledgerValues:readonly unknown[]|undefined;let cursorValue:unknown;
 const log={address:market.tokenAddress,topics:[transferTopic,"0x"+from.slice(2).padStart(64,"0"),
   "0x"+market.marketBuybackWallet.slice(2).padStart(64,"0")],data:"0x"+word(750n),
   transactionHash:txHash,logIndex:"0x1",blockNumber:"0x50"};
 const pool={connect:async()=>({query:async<Row=Record<string,unknown>>(sql:string,values:readonly unknown[]=[]):Promise<{rows:Row[];rowCount:number}>=>{
   calls.push(sql);
   if(sql.includes("SELECT last_scanned_block::text"))return{rows:[{last_scanned_block:"0"}] as Row[],rowCount:1};
   if(sql.includes("INSERT INTO abc_private.treasury_abc_inventory_ledger")){ledgerValues=values;return{rows:[],rowCount:1};}
   if(sql.includes("UPDATE abc_private.treasury_abc_funding_scan_cursor")){cursorValue=values[0];return{rows:[],rowCount:1};}
   return{rows:[],rowCount:1};
  },release:()=>{}})} as unknown as SqlPool;
 const rpc=async(method:string)=>{
   if(method==="eth_chainId")return "0x1237";
   if(method==="eth_blockNumber")return "0x64";
   if(method==="eth_getLogs")return [log];
   if(method==="eth_getTransactionReceipt")return {status:"0x1",blockNumber:"0x50",logs:[log]};
   if(method==="eth_getBlockByNumber")return {timestamp:"0x65"};
   throw new Error("Unexpected RPC "+method);
 };
 const result=await scanManualAbcReturnWalletFunding({pool,rpc:rpc as never,confirmations:1,maxBlockRange:1500});
 assert.equal(result.credited,1);
 assert.equal(result.status,"SCANNED");
 assert.equal(ledgerValues?.[1],"750");
 assert.equal(ledgerValues?.[2],txHash);
 assert.equal(cursorValue,"99");
 assert.ok(calls.some(sql=>sql.includes("MANUAL_RETURN_WALLET_FUNDING"))===false);
});
