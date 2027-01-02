import { randomUUID } from "node:crypto";
import { decodeFunctionData, keccak256, toFunctionSelector, toHex } from "viem";
import type { SqlPool } from "./quote-issuer.js";
import type { RpcTransport } from "./pons-v4-readonly-provider.js";
import type { ExecutionRequest } from "./execution-controller.js";
import type { VaultPayoutCall } from "./treasury-vault-call.js";
import { ABC_RECIPIENT_TREASURY_VAULT_ABI, encodeVaultPayoutCall } from "./treasury-vault-call.js";
import { createVaultPayoutReceiptVerifier } from "./vault-payout-receipt-verifier.js";
import { getOperatorCycle, finalizeParticipantCyclePayout } from "./settlement-api.js";
import { accrueParticipantCycleReferralReward } from "./referral-accounting.js";
import { MAX_CYCLE_PAYOUT_USDG_ATOMIC } from "../domain/participant-cycle.js";

interface DueCycle { id:string; wallet_address:string; total_payout_usdg_atomic:string; status:string; return_tx_hash:string; return_block_number:string; abc_returned_atomic:string; }
interface Executor { execute(request:ExecutionRequest):Promise<{status:"SUBMITTED";transactionHash:string}|{status:"ALREADY_SUBMITTED"}>; }
interface PolicySigner { signPayout(payout:VaultPayoutCall & {vaultAddress:`0x${string}`}):Promise<`0x${string}`>; }

const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const ADDRESS=/^0x[0-9a-f]{40}$/i;
const rpcBigInt=(value:unknown,label:string):bigint=>{
 if(typeof value!=="string"||!/^0x[0-9a-f]+$/i.test(value)) throw new Error("RPC "+label+" is invalid");
 return BigInt(value);
};

/**
 * Executes due, already-queued participant payouts through the exact vault method.
 * This worker never checks or derives accrued budget from the live vault USDG balance;
 * the participant cycle's already-reserved payout amount is the authoritative amount.
 */
export async function processDueParticipantCyclePayouts(input:{
 pool:SqlPool; rpc:RpcTransport; executor:Executor; policySigner:PolicySigner;
 executorAddress:string; vaultAddress:string; now?:()=>number; limit?:number;
}):Promise<{scanned:number;submitted:number;alreadySubmitted:number;skipped:number;failed:number}>{
 if(!ADDRESS.test(input.executorAddress)||!ADDRESS.test(input.vaultAddress)) throw new Error("Vault executor configuration is invalid");
 const limit=input.limit??10;
 if(!Number.isSafeInteger(limit)||limit<1||limit>50) throw new Error("Invalid payout batch size");
 const client=await input.pool.connect();
 let rows:DueCycle[];
 try{
  const result=await client.query<DueCycle>(
   `SELECT id,lower(wallet_address) AS wallet_address,total_payout_usdg_atomic::text,status,
            return_tx_hash,return_block_number::text,abc_returned_atomic::text
      FROM abc_private.participant_cycles
     WHERE status IN ('PAYOUT_QUEUED','CANCEL_PENDING')
       AND reserved_usdg_atomic IS NOT NULL
       AND reserved_usdg_atomic >= total_payout_usdg_atomic
       AND total_payout_usdg_atomic > 0
       AND return_tx_hash IS NOT NULL AND return_block_number IS NOT NULL AND abc_returned_atomic > 0
       AND (status='CANCEL_PENDING' OR estimated_payout_at<=clock_timestamp())
     ORDER BY CASE WHEN status='CANCEL_PENDING' THEN 0 ELSE 1 END,
              payout_queue_entered_at,id
     LIMIT $1`,[limit]);
  rows=result.rows;
 }finally{client.release();}
 let submitted=0,alreadySubmitted=0,skipped=0,failed=0;
 for(const cycle of rows){
  try{
   if(!UUID.test(cycle.id)||!ADDRESS.test(cycle.wallet_address)||!/^0x[0-9a-f]{64}$/i.test(cycle.return_tx_hash)||!/^\d+$/.test(cycle.return_block_number)||!/^\d+$/.test(cycle.abc_returned_atomic)||BigInt(cycle.abc_returned_atomic)<=0n||BigInt(cycle.total_payout_usdg_atomic)<=0n||BigInt(cycle.total_payout_usdg_atomic)>MAX_CYCLE_PAYOUT_USDG_ATOMIC){skipped++;continue;}
   const now=(input.now??Date.now)();
   if(!Number.isSafeInteger(now)||now<0) throw new Error("Worker clock is invalid");
   const payoutId=keccak256(toHex("ABC:participant-cycle-payout:"+cycle.id));
   // Deterministic per-cycle nonce makes retries stable and vault replay protection independent.
   const vaultNonce=BigInt(payoutId);
   const expiry=BigInt(Math.floor(now/1000)+300);
   const unsigned:VaultPayoutCall={
    recipient:cycle.wallet_address as `0x${string}`,
    amountUsdGAtomic:BigInt(cycle.total_payout_usdg_atomic),
    payoutId,nonce:vaultNonce,expiry,policySignature:"0x" as `0x${string}`,
   };
   const policySignature=await input.policySigner.signPayout({...unsigned,vaultAddress:input.vaultAddress as `0x${string}`});
   const data=encodeVaultPayoutCall({...unsigned,policySignature});
   const [nonceRaw,gasRaw,priorityRaw,blockRaw]=await Promise.all([
    input.rpc("eth_getTransactionCount",[input.executorAddress,"pending"]),
    input.rpc("eth_estimateGas",[{from:input.executorAddress,to:input.vaultAddress,data,value:"0x0"}]),
    input.rpc("eth_maxPriorityFeePerGas",[]),
    input.rpc("eth_getBlockByNumber",["latest",false]),
   ]);
   if(!blockRaw||typeof blockRaw!=="object"||!("baseFeePerGas" in blockRaw)) throw new Error("Latest block base fee unavailable");
   const baseFee=rpcBigInt((blockRaw as {baseFeePerGas:unknown}).baseFeePerGas,"base fee");
   const priority=rpcBigInt(priorityRaw,"priority fee");
   const gasEstimate=rpcBigInt(gasRaw,"gas estimate");
   const gasLimit=(gasEstimate*120n+99n)/100n;
   const maxFee=baseFee*2n+priority;
   const request:ExecutionRequest={
    chainId:4663,to:input.vaultAddress,data,valueWei:0n,gasLimit,
    maxFeePerGasWei:maxFee,maxPriorityFeePerGasWei:priority,
    nonce:rpcBigInt(nonceRaw,"pending nonce"),
    amountUsdGAtomic:unsigned.amountUsdGAtomic,
    expiresAtMs:now+240_000,idempotencyKey:"abc-payout:"+cycle.id+":"+randomUUID(),
   };
   const result=await input.executor.execute(request);
   if(result.status==="SUBMITTED") submitted++; else alreadySubmitted++;
  }catch(error){
   failed++;
   console.warn(JSON.stringify({event:"ABC_PAYOUT_ROW_FAILED",cycleId:cycle.id,
    error:String(error instanceof Error?error.message:error).replace(/0x[0-9a-f]{64,}/gi,"[redacted]").slice(0,200)}));
  }
 }
 return {scanned:rows.length,submitted,alreadySubmitted,skipped,failed};
}

const USED_PAYOUT_ID_SELECTOR = toFunctionSelector("usedPayoutId(bytes32)");

async function markSubmittedPayoutDeadIfProven(input: {
 pool: SqlPool; rpc: RpcTransport; journalId: string; transactionHash: string;
 vaultAddress: string; requestData: string;
}): Promise<boolean> {
 const finalizedRaw = await input.rpc("eth_getBlockByNumber", ["finalized", false]);
 if (!finalizedRaw || typeof finalizedRaw !== "object") return false;
 const finalized = finalizedRaw as { number?: unknown; timestamp?: unknown };
 if (typeof finalized.number !== "string" || typeof finalized.timestamp !== "string") return false;
 const finalizedNumber = BigInt(finalized.number);
 const finalizedTimestamp = BigInt(finalized.timestamp);
 const decoded = decodeFunctionData({
  abi: ABC_RECIPIENT_TREASURY_VAULT_ABI,
  data: input.requestData as `0x${string}`,
 });
 if (decoded.functionName !== "executePayout") return false;
 const payoutId = decoded.args[2];
 const expiry = decoded.args[4];
 const receiptRaw = await input.rpc("eth_getTransactionReceipt", [input.transactionHash]);
 let reason: string | null = null;
 if (receiptRaw && typeof receiptRaw === "object") {
  const receipt = receiptRaw as { status?: unknown; blockNumber?: unknown };
  if (receipt.status !== "0x0" || typeof receipt.blockNumber !== "string") return false;
  if (BigInt(receipt.blockNumber) > finalizedNumber) return false;
  reason = "FINALIZED_REVERTED_TRANSACTION";
 } else {
  if (finalizedTimestamp <= expiry) return false;
  const usedRaw = await input.rpc("eth_call", [{
   to: input.vaultAddress,
   data: USED_PAYOUT_ID_SELECTOR + payoutId.slice(2),
  }, finalized.number]);
  if (typeof usedRaw !== "string" || !/^0x[0-9a-f]{64}$/i.test(usedRaw)) return false;
  if (BigInt(usedRaw) !== 0n) return false;
  reason = "EXPIRED_AND_UNUSED_PAYOUT_ID";
 }
 const client = await input.pool.connect();
 try {
  const updated = await client.query(
   `UPDATE abc_private.execution_journal
       SET status='DEAD',failure_reason=$2,updated_at=clock_timestamp()
     WHERE id=$1 AND status='SUBMITTED'`,
   [input.journalId, reason],
  );
  return updated.rowCount === 1;
 } finally { client.release(); }
}

/** Finalizes only vault payouts whose exact call, events and chain finality have been verified. */
export async function reconcileSubmittedVaultPayouts(input:{
 pool:SqlPool; rpc:RpcTransport; executorAddress:string; vaultAddress:string;
 limit?:number;
}):Promise<{scanned:number;finalized:number;pending:number;rejected:number;referralsPending:number}>{
 const limit=input.limit??25;
 if(!Number.isSafeInteger(limit)||limit<1||limit>100) throw new Error("Invalid vault reconciliation batch size");
 const verifier=createVaultPayoutReceiptVerifier(input.rpc,input.executorAddress,input.vaultAddress);
 const client=await input.pool.connect();
 let rows:Array<{id:string;idempotency_key:string;transaction_hash:string;request_payload:Record<string,unknown>|null}>;
 try{
  const result=await client.query<{id:string;idempotency_key:string;transaction_hash:string;request_payload:Record<string,unknown>|null}>(
   `SELECT j.id,j.idempotency_key,j.transaction_hash,j.request_payload
      FROM abc_private.execution_journal j
      LEFT JOIN abc_private.execution_receipt_reconciliations r ON r.execution_journal_id=j.id
     WHERE j.status='SUBMITTED' AND j.transaction_hash IS NOT NULL
       AND j.request_payload IS NOT NULL AND r.execution_journal_id IS NULL
       AND j.idempotency_key LIKE 'abc-payout:%'
     ORDER BY j.submitted_at ASC LIMIT $1`,[limit]);
  rows=result.rows;
 }finally{client.release();}
 let finalized=0,pending=0,rejected=0,referralsPending=0;
 for(const row of rows){
  try{
   const match=/^abc-payout:([0-9a-f-]{36})(?::[0-9a-f-]{36})?$/i.exec(row.idempotency_key);
   const p=row.request_payload;
   if(!match||!p||p.idempotencyKey!==row.idempotency_key||p.chainId!==4663||
      typeof p.to!=="string"||p.to.toLowerCase()!==input.vaultAddress.toLowerCase()||
      typeof p.data!=="string"||!/^0x[0-9a-f]+$/i.test(p.data)||
      !["valueWei","gasLimit","maxFeePerGasWei","maxPriorityFeePerGasWei","nonce","amountUsdGAtomic"].every(k=>typeof p[k]==="string"&&/^(0|[1-9][0-9]*)$/.test(p[k] as string))||
      typeof p.expiresAtMs!=="number"||!Number.isSafeInteger(p.expiresAtMs)){
    rejected++;continue;
   }
   const request:ExecutionRequest={
    chainId:4663,to:p.to,data:p.data,valueWei:BigInt(p.valueWei as string),
    gasLimit:BigInt(p.gasLimit as string),maxFeePerGasWei:BigInt(p.maxFeePerGasWei as string),
    maxPriorityFeePerGasWei:BigInt(p.maxPriorityFeePerGasWei as string),nonce:BigInt(p.nonce as string),
    amountUsdGAtomic:BigInt(p.amountUsdGAtomic as string),expiresAtMs:p.expiresAtMs,idempotencyKey:row.idempotency_key,
   };
   const markedDead = await markSubmittedPayoutDeadIfProven({
    pool: input.pool, rpc: input.rpc, journalId: row.id,
    transactionHash: row.transaction_hash, vaultAddress: input.vaultAddress,
    requestData: request.data,
   });
   if (markedDead) { rejected++; continue; }
   const cycle=await getOperatorCycle(input.pool,match[1]!);
   if(!cycle) throw new Error("Queued participant cycle not found for verified payout");
   const payout=await verifier.verify({
    transactionHash:row.transaction_hash,request,
    participantReturn:{
     transactionHash:cycle.return_tx_hash,
     blockNumber:BigInt(cycle.return_block_number),
     participantWallet:cycle.wallet_address,
     amountAbcAtomic:BigInt(cycle.abc_returned_atomic),
    },
   });
   const result=await finalizeParticipantCyclePayout(input.pool,cycle,payout);
   const save=await input.pool.connect();
   try{
    await save.query(
     `INSERT INTO abc_private.execution_receipt_reconciliations
       (execution_journal_id,transaction_hash,receipt_evidence)
      VALUES($1,$2,$3::jsonb) ON CONFLICT(execution_journal_id) DO NOTHING`,
     [row.id,row.transaction_hash,JSON.stringify(payout, (_key,value) => typeof value === "bigint" ? value.toString() : value)]);
   }finally{save.release();}
   if(result.status==="SETTLED"){
    try{await accrueParticipantCycleReferralReward(input.pool,cycle.id);}catch{referralsPending++;}
   }
   finalized++;
  }catch(error){
   pending++;
   console.warn(JSON.stringify({event:"ABC_PAYOUT_RECONCILIATION_ROW_FAILED",journalId:row.id,
    error:String(error instanceof Error?error.message:error).replace(/0x[0-9a-f]{64,}/gi,"[redacted]").slice(0,200)}));
  }
 }
 return {scanned:rows.length,finalized,pending,rejected,referralsPending};
}
