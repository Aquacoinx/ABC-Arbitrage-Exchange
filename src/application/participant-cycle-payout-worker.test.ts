import test from "node:test";
import assert from "node:assert/strict";
import { decodeFunctionData } from "viem";
import { processDueParticipantCyclePayouts } from "./participant-cycle-payout-worker.js";
import { ABC_RECIPIENT_TREASURY_VAULT_ABI } from "./treasury-vault-call.js";
import type { SqlPool, SqlClient, SqlResult } from "./quote-issuer.js";
import type { ExecutionRequest } from "./execution-controller.js";

const cycleId="00000000-0000-4000-8000-000000000001";
const wallet="0x1111111111111111111111111111111111111111";
const executorAddress="0x2222222222222222222222222222222222222222";
const vaultAddress="0x3333333333333333333333333333333333333333";

test("due cycle worker submits the exact reserved USDG amount through executePayout without checking live vault balance",async()=>{
 let request:ExecutionRequest|undefined;
 let policyAmount=0n;
 const calls:string[]=[];
 const pool:SqlPool={
  async connect():Promise<SqlClient>{
   return {async query<T>(sql:string):Promise<SqlResult<T>>{
    calls.push(sql);
    return {rows:[{id:cycleId,wallet_address:wallet,total_payout_usdg_atomic:"52500000",status:"PAYOUT_QUEUED",return_tx_hash:"0x"+"e".repeat(64),return_block_number:"15",abc_returned_atomic:"2000000000000000000"} as T],rowCount:1};
   },release(){}};
  }
 };
 const rpc=async(method:string):Promise<unknown>=>{
  calls.push(method);
  if(method==="eth_getTransactionCount")return "0x7";
  if(method==="eth_estimateGas")return "0x186a0";
  if(method==="eth_maxPriorityFeePerGas")return "0x5f5e100";
  if(method==="eth_getBlockByNumber")return {baseFeePerGas:"0x1dcd6500"};
  throw new Error("Unexpected RPC "+method);
 };
 const result=await processDueParticipantCyclePayouts({
  pool,rpc:rpc as never,executorAddress,vaultAddress,now:()=>1_900_000_000_000,
  policySigner:{async signPayout(payout){policyAmount=payout.amountUsdGAtomic;return ("0x"+"1".repeat(130)) as `0x${string}`;}},
  executor:{async execute(value){request=value;return {status:"SUBMITTED",transactionHash:"0x"+"a".repeat(64)};}},
 });
 assert.deepEqual(result,{scanned:1,submitted:1,alreadySubmitted:0,skipped:0,failed:0});
 assert.equal(policyAmount,52_500_000n);
 assert.ok(request);
 assert.equal(request.to,vaultAddress);
 const decoded=decodeFunctionData({abi:ABC_RECIPIENT_TREASURY_VAULT_ABI,data:request.data as `0x${string}`});
 assert.equal(decoded.functionName,"executePayout");
 assert.equal(decoded.args[0].toLowerCase(),wallet.toLowerCase());
 assert.equal(decoded.args[1],52_500_000n);
 assert.ok(calls.every(x=>!x.includes("balanceOf")));
 assert.ok(!calls.some(x=>x==="eth_call"));
});
