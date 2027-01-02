import type { SqlPool } from "./quote-issuer.js";

type Client = Awaited<ReturnType<SqlPool["connect"]>>;
export type AbcCycleStatus =
  | "HOLDING" | "DEPOSIT_REQUESTED" | "DEPOSIT_VERIFIED" | "RETURN_QUEUED"
  | "RETURN_SUBMITTED" | "SETTLED" | "CANCEL_REQUESTED" | "CANCEL_REFUND_QUEUED"
  | "CANCEL_REFUND_SUBMITTED" | "CANCELLED" | "REJECTED";

const TX=/^0x[0-9a-f]{64}$/i;
const ADDRESS=/^0x[0-9a-f]{40}$/i;
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function atomic(value: bigint,label:string):void {
  if(value<=0n||value>=10n**78n) throw new Error(label+"_OUT_OF_RANGE");
}
function validateEvent(input:{transactionHash:string;logIndex:number;blockNumber:bigint;blockTimestamp:Date}):void {
  if(!TX.test(input.transactionHash)||!Number.isSafeInteger(input.logIndex)||input.logIndex<0||
     input.blockNumber<=0n||!Number.isFinite(input.blockTimestamp.getTime())) throw new Error("INVALID_FINALIZED_ABC_EVENT");
}
async function transaction<T>(pool:SqlPool,fn:(client:Client)=>Promise<T>):Promise<T>{
  const client=await pool.connect(); let open=false;
  try{await client.query("BEGIN ISOLATION LEVEL SERIALIZABLE");open=true;const value=await fn(client);await client.query("COMMIT");open=false;return value;}
  catch(error){if(open){try{await client.query("ROLLBACK");}catch{/* preserve original */}}throw error;}
  finally{client.release();}
}

/** Pure state policy used by the API and tests. */
export function cancellationTransition(status:AbcCycleStatus):AbcCycleStatus {
  if(status==="HOLDING") return "CANCELLED";
  if(status==="DEPOSIT_REQUESTED") return "CANCEL_REQUESTED";
  if(status==="RETURN_SUBMITTED") return "RETURN_SUBMITTED";
  if(status==="DEPOSIT_VERIFIED"||status==="RETURN_QUEUED") return "CANCEL_REFUND_QUEUED";
  if(status==="CANCEL_REQUESTED"||status==="CANCEL_REFUND_QUEUED"||status==="CANCEL_REFUND_SUBMITTED") return status;
  throw new Error("ABC_CYCLE_NOT_CANCELLABLE");
}

/** Selects participants whose selected expiry is within one hour; never transfers tokens. */
export async function requestDueAbcDeposits(pool:SqlPool,limit=100,now=new Date()):Promise<Array<{cycleId:string;walletAddress:string;expiresAt:Date}>> {
  if(!Number.isSafeInteger(limit)||limit<1||limit>500||!Number.isFinite(now.getTime())) throw new Error("INVALID_DEPOSIT_BATCH");
  return transaction(pool,async(client)=>{
    const r=await client.query<{cycle_id:string;wallet_address:string;expires_at:Date}>(
      `WITH due AS (
         SELECT cycle_id FROM abc_private.participant_abc_cycle_state
          WHERE status='HOLDING' AND expires_at>$1::timestamptz
            AND expires_at<=$1::timestamptz+interval '1 hour'
          ORDER BY expires_at,cycle_id LIMIT $2 FOR UPDATE SKIP LOCKED
       )
       UPDATE abc_private.participant_abc_cycle_state s
          SET status='DEPOSIT_REQUESTED',deposit_requested_at=$1::timestamptz,updated_at=clock_timestamp()
         FROM due WHERE s.cycle_id=due.cycle_id
       RETURNING s.cycle_id,s.wallet_address,s.expires_at`,[now,limit]);
    return r.rows.map(x=>({cycleId:x.cycle_id,walletAddress:x.wallet_address,expiresAt:x.expires_at}));
  });
}

/** Creates the ABC lifecycle state for a verified participant purchase and selected 1-24h hold. */
export async function createAbcParticipantCycle(input:{
  pool:SqlPool;cycleId:string;walletAddress:string;waitMs:number;now?:Date;
}):Promise<Date>{
  if(!UUID.test(input.cycleId)||!ADDRESS.test(input.walletAddress)||!Number.isSafeInteger(input.waitMs)||
     input.waitMs<3_600_000||input.waitMs>86_400_000) throw new Error("INVALID_ABC_CYCLE_TERMS");
  const now=input.now??new Date(); if(!Number.isFinite(now.getTime())) throw new Error("INVALID_CYCLE_CLOCK");
  return transaction(input.pool,async(client)=>{
    const cycle=await client.query<{wallet_address:string;purchase_block_timestamp:Date}>(
      "SELECT lower(wallet_address) AS wallet_address,purchase_block_timestamp FROM abc_private.participant_cycles WHERE id=$1 FOR UPDATE",[input.cycleId]);
    const row=cycle.rows[0]; if(!row||row.wallet_address!==input.walletAddress.toLowerCase()) throw new Error("PARTICIPANT_PURCHASE_NOT_OWNED");
    const expiry=new Date(now.getTime()+input.waitMs);
    await client.query(
      `INSERT INTO abc_private.participant_abc_cycle_state(cycle_id,wallet_address,expires_at,selected_wait_ms)
       VALUES($1,$2,$3,$4) ON CONFLICT(cycle_id) DO NOTHING`,
      [input.cycleId,input.walletAddress.toLowerCase(),expiry,input.waitMs],
    );
    const stored=await client.query<{expires_at:Date}>("SELECT expires_at FROM abc_private.participant_abc_cycle_state WHERE cycle_id=$1",[input.cycleId]);
    if(!stored.rows[0]) throw new Error("ABC_CYCLE_STATE_CREATE_FAILED");
    return stored.rows[0].expires_at;
  });
}

/** Cancellation never assumes an inbound transfer is absent while a deposit request is open. */
export async function requestAbcCycleCancellation(pool:SqlPool,cycleId:string,walletAddress:string,now=new Date()):Promise<{status:AbcCycleStatus;refundAmountAbcAtomic:string|null}>{
  if(!UUID.test(cycleId)||!ADDRESS.test(walletAddress)||!Number.isFinite(now.getTime())) throw new Error("INVALID_CANCELLATION_IDENTITY");
  return transaction(pool,async(client)=>{
    const r=await client.query<{status:AbcCycleStatus;deposit_amount_abc_atomic:string|null}>(
      "SELECT status,deposit_amount_abc_atomic::text FROM abc_private.participant_abc_cycle_state WHERE cycle_id=$1 AND wallet_address=$2 FOR UPDATE",
      [cycleId,walletAddress.toLowerCase()]);
    const row=r.rows[0]; if(!row) throw new Error("ABC_CYCLE_NOT_FOUND");
    const next=cancellationTransition(row.status);
    if(row.status==="RETURN_QUEUED") await client.query("UPDATE abc_private.participant_abc_inventory_reservations SET status=$2,updated_at=clock_timestamp() WHERE cycle_id=$1 AND status=$3",[cycleId,"RELEASED","ACTIVE"]);
    await client.query(
      `UPDATE abc_private.participant_abc_cycle_state
          SET status=$2,cancellation_requested_at=COALESCE(cancellation_requested_at,$3),
              cancelled_at=CASE WHEN $2='CANCELLED' THEN $3 ELSE cancelled_at END,updated_at=clock_timestamp()
        WHERE cycle_id=$1`,[cycleId,next,now]);
    const refund=(next==="CANCEL_REFUND_QUEUED")?row.deposit_amount_abc_atomic:null;
    return {status:next,refundAmountAbcAtomic:refund};
  });
}

/** Caller must verify token, recipient, amount, receipt status and finalized block before calling. */
export async function recordFinalizedParticipantAbcDeposit(input:{
  pool:SqlPool;cycleId:string;walletAddress:string;amountAbcAtomic:bigint;
  transactionHash:string;logIndex:number;blockNumber:bigint;blockTimestamp:Date;
}):Promise<{status:AbcCycleStatus;amountAbcAtomic:string}>{
  atomic(input.amountAbcAtomic,"DEPOSIT_AMOUNT");validateEvent(input);
  if(!UUID.test(input.cycleId)||!ADDRESS.test(input.walletAddress)) throw new Error("INVALID_DEPOSIT_IDENTITY");
  return transaction(input.pool,async(client)=>{
    const r=await client.query<{status:AbcCycleStatus;expires_at:Date}>(
      "SELECT status,expires_at FROM abc_private.participant_abc_cycle_state WHERE cycle_id=$1 AND wallet_address=$2 FOR UPDATE",
      [input.cycleId,input.walletAddress.toLowerCase()]);
    const status=r.rows[0]?.status;
    if(status!=="DEPOSIT_REQUESTED"&&status!=="CANCEL_REQUESTED") throw new Error("ABC_DEPOSIT_NOT_EXPECTED");
    if(!r.rows[0] || input.blockTimestamp.getTime()>new Date(r.rows[0].expires_at).getTime())
      throw new Error("ABC_DEPOSIT_EXPIRED");
    await client.query(
      `INSERT INTO abc_private.treasury_abc_inventory_ledger
       (event_key,inventory_bucket,direction,source_type,cycle_id,amount_abc_atomic,transaction_hash,log_index,block_number,block_timestamp)
       VALUES($1,'PARTICIPANT_CUSTODY','CREDIT','PARTICIPANT_DEPOSIT',$2,$3,$4,$5,$6,$7)`,
      ["abc-participant-deposit:"+input.cycleId,input.cycleId,input.amountAbcAtomic.toString(),input.transactionHash.toLowerCase(),input.logIndex,input.blockNumber.toString(),input.blockTimestamp]);
    const next:AbcCycleStatus=status==="CANCEL_REQUESTED"?"CANCEL_REFUND_QUEUED":"DEPOSIT_VERIFIED";
    await client.query(
      `UPDATE abc_private.participant_abc_cycle_state SET status=$2,deposit_amount_abc_atomic=$3,
       deposit_transaction_hash=$4,deposit_log_index=$5,deposit_block_number=$6,deposit_block_timestamp=$7,
       updated_at=clock_timestamp() WHERE cycle_id=$1`,
      [input.cycleId,next,input.amountAbcAtomic.toString(),input.transactionHash.toLowerCase(),input.logIndex,input.blockNumber.toString(),input.blockTimestamp]);
    return {status:next,amountAbcAtomic:input.amountAbcAtomic.toString()};
  });
}

/** Treasury inventory excludes participant custody and all active return reservations. */
export async function reserveTreasuryAbcInventory(input:{
  pool:SqlPool;cycleId:string;returnAmountAbcAtomic:bigint;now?:Date;
  quoteEvidence?:Record<string,unknown>;targetUsdGAtomic?:bigint;returnBps?:bigint;
}):Promise<{reservedAbcAtomic:string;availableAfterAbcAtomic:string}>{
  atomic(input.returnAmountAbcAtomic,"RETURN_AMOUNT");
  return transaction(input.pool,async(client)=>{
    const cycle=await client.query<{status:AbcCycleStatus;deposit_amount_abc_atomic:string;expires_at:Date}>(
      "SELECT status,deposit_amount_abc_atomic::text,expires_at FROM abc_private.participant_abc_cycle_state WHERE cycle_id=$1 FOR UPDATE",[input.cycleId]);
    const row=cycle.rows[0]; if(!row||row.status!=="DEPOSIT_VERIFIED") throw new Error("ABC_DEPOSIT_NOT_VERIFIED");
    if((input.now??new Date())<row.expires_at) throw new Error("ABC_SELECTED_EXPIRY_NOT_REACHED");
    if(input.returnAmountAbcAtomic<=BigInt(row.deposit_amount_abc_atomic)) throw new Error("ABC_RETURN_MUST_EXCEED_DEPOSIT_PRINCIPAL");
    const inv=await client.query<{credits:string;debits:string;reserved:string}>(
      `SELECT COALESCE(sum(amount_abc_atomic) FILTER(WHERE direction='CREDIT'),0)::text credits,
              COALESCE(sum(amount_abc_atomic) FILTER(WHERE direction='DEBIT'),0)::text debits,
              COALESCE((SELECT sum(amount_abc_atomic) FROM abc_private.participant_abc_inventory_reservations WHERE status='ACTIVE'),0)::text reserved
         FROM abc_private.treasury_abc_inventory_ledger WHERE inventory_bucket='TREASURY'`);
    const available=BigInt(inv.rows[0]!.credits)-BigInt(inv.rows[0]!.debits)-BigInt(inv.rows[0]!.reserved);
    if(available<input.returnAmountAbcAtomic) throw new Error("INSUFFICIENT_VERIFIED_TREASURY_ABC");
    await client.query("INSERT INTO abc_private.participant_abc_inventory_reservations(cycle_id,amount_abc_atomic) VALUES($1,$2)",[input.cycleId,input.returnAmountAbcAtomic.toString()]);
    if(input.quoteEvidence&&(!input.targetUsdGAtomic||input.targetUsdGAtomic<=0n||input.returnBps===undefined||input.returnBps<200n||input.returnBps>500n)) throw new Error("ABC_RETURN_QUOTE_AUDIT_FIELDS_INVALID");
    await client.query("UPDATE abc_private.participant_abc_cycle_state SET status=$6,return_amount_abc_atomic=$2,return_target_usdg_atomic=$3,return_bps=$4,return_quote_evidence=$5::jsonb,updated_at=clock_timestamp() WHERE cycle_id=$1",[input.cycleId,input.returnAmountAbcAtomic.toString(),input.targetUsdGAtomic?.toString()??null,input.returnBps?.toString()??null,input.quoteEvidence?JSON.stringify(input.quoteEvidence):null,"RETURN_QUEUED"]);
    return {reservedAbcAtomic:input.returnAmountAbcAtomic.toString(),availableAfterAbcAtomic:(available-input.returnAmountAbcAtomic).toString()};
  });
}

/** A verified finalized Pons buyback leg credits Treasury inventory once. */
export async function recordFinalizedTreasuryAbcBuyback(input:{
  pool:SqlPool;buybackCycleId:string;transactionHash:string;logIndex:number;blockNumber:bigint;blockTimestamp:Date;amountAbcAtomic:bigint;
}):Promise<void>{
  atomic(input.amountAbcAtomic,"BUYBACK_AMOUNT");validateEvent(input);
  return transaction(input.pool,async(client)=>{
    const r=await client.query<{status:string;transaction_hash:string|null;actual_abc_received_atomic:string|null;abc_transfer_log_index:number|null}>(
      "SELECT status,transaction_hash,actual_abc_received_atomic::text,abc_transfer_log_index FROM abc_private.participant_cycle_market_buybacks WHERE cycle_id=$1 FOR UPDATE",[input.buybackCycleId]);
    const leg=r.rows[0];
    if(!leg||leg.status!=="FINALIZED"||leg.transaction_hash?.toLowerCase()!==input.transactionHash.toLowerCase()||
       leg.actual_abc_received_atomic!==input.amountAbcAtomic.toString()||leg.abc_transfer_log_index!==input.logIndex)
      throw new Error("FINALIZED_BUYBACK_RECEIPT_MISMATCH");
    await client.query(
      `INSERT INTO abc_private.treasury_abc_inventory_ledger
       (event_key,inventory_bucket,direction,source_type,buyback_cycle_id,amount_abc_atomic,transaction_hash,log_index,block_number,block_timestamp)
       VALUES($1,'TREASURY','CREDIT','MARKET_BUYBACK',$2,$3,$4,$5,$6,$7) ON CONFLICT(event_key) DO NOTHING`,
      ["abc-market-buyback:"+input.buybackCycleId,input.buybackCycleId,input.amountAbcAtomic.toString(),input.transactionHash.toLowerCase(),input.logIndex,input.blockNumber.toString(),input.blockTimestamp]);
  });
}

/** Mark only an already-verified, submitted ABC transfer; broadcast is performed elsewhere. */
export async function markAbcReturnSubmitted(input:{
  pool:SqlPool;cycleId:string;transactionHash:string;cancellationRefund?:boolean;
}):Promise<void>{
  if(!UUID.test(input.cycleId)||!TX.test(input.transactionHash)) throw new Error("INVALID_ABC_RETURN_SUBMISSION");
  await transaction(input.pool,async(client)=>{
    const r=await client.query<{status:AbcCycleStatus;wallet_address:string}>(
      "SELECT status,wallet_address FROM abc_private.participant_abc_cycle_state WHERE cycle_id=$1 FOR UPDATE",[input.cycleId]);
    const status=r.rows[0]?.status;
    const allowed=input.cancellationRefund?status==="CANCEL_REFUND_QUEUED":status==="RETURN_QUEUED";
    if(!allowed) throw new Error("ABC_RETURN_NOT_QUEUED");
    await client.query("UPDATE abc_private.participant_abc_cycle_state SET status=$2,return_transaction_hash=$3,updated_at=clock_timestamp() WHERE cycle_id=$1",
      [input.cycleId,input.cancellationRefund?"CANCEL_REFUND_SUBMITTED":"RETURN_SUBMITTED",input.transactionHash.toLowerCase()]);
  });
}

/** Caller must first independently verify exact token, sender, recipient, amount and finalized receipt. */
export async function recordFinalizedParticipantAbcReturn(input:{
  pool:SqlPool;cycleId:string;transactionHash:string;logIndex:number;blockNumber:bigint;blockTimestamp:Date;
  actualAmountAbcAtomic:bigint;cancellationRefund?:boolean;
}):Promise<void>{
  atomic(input.actualAmountAbcAtomic,"FINAL_RETURN_AMOUNT");validateEvent(input);
  await transaction(input.pool,async(client)=>{
    const r=await client.query<{status:AbcCycleStatus;wallet_address:string;deposit_amount_abc_atomic:string;return_amount_abc_atomic:string|null;return_transaction_hash:string|null;return_log_index:number|null}>(
      "SELECT status,wallet_address,deposit_amount_abc_atomic::text,return_amount_abc_atomic::text,return_transaction_hash,return_log_index FROM abc_private.participant_abc_cycle_state WHERE cycle_id=$1 FOR UPDATE",[input.cycleId]);
    const row=r.rows[0]; if(!row) throw new Error("ABC_CYCLE_NOT_FOUND");
    const cancel=input.cancellationRefund===true;
    // A crash after the lifecycle commit but before journal reconciliation is safe:
    // replaying the same finalized receipt is an idempotent no-op.
    if ((cancel && row.status==="CANCELLED" || !cancel && row.status==="SETTLED") &&
        row.return_transaction_hash?.toLowerCase()===input.transactionHash.toLowerCase() &&
        row.return_log_index===input.logIndex &&
        input.actualAmountAbcAtomic===BigInt(cancel?row.deposit_amount_abc_atomic:row.return_amount_abc_atomic??"0")) return;
    if(cancel){
      if(row.status!=="CANCEL_REFUND_SUBMITTED"||row.return_transaction_hash?.toLowerCase()!==input.transactionHash.toLowerCase()||
         input.actualAmountAbcAtomic!==BigInt(row.deposit_amount_abc_atomic)) throw new Error("ABC_CANCEL_REFUND_MUST_RETURN_EXACT_PRINCIPAL");
    }else{
      if(row.status!=="RETURN_SUBMITTED"||row.return_transaction_hash?.toLowerCase()!==input.transactionHash.toLowerCase()||
         input.actualAmountAbcAtomic!==BigInt(row.return_amount_abc_atomic??"0")) throw new Error("ABC_RETURN_FINALIZATION_MISMATCH");
    }
    const bucket=cancel?"PARTICIPANT_CUSTODY":"TREASURY";
    const source=cancel?"CANCELLATION_REFUND":"PARTICIPANT_RETURN";
    await client.query(
      `INSERT INTO abc_private.treasury_abc_inventory_ledger
       (event_key,inventory_bucket,direction,source_type,cycle_id,amount_abc_atomic,transaction_hash,log_index,block_number,block_timestamp)
       VALUES($1,$2,'DEBIT',$3,$4,$5,$6,$7,$8,$9) ON CONFLICT(event_key) DO NOTHING`,
      [(cancel?"abc-cancel-refund:":"abc-participant-return:")+input.cycleId,bucket,source,input.cycleId,input.actualAmountAbcAtomic.toString(),input.transactionHash.toLowerCase(),input.logIndex,input.blockNumber.toString(),input.blockTimestamp]);
    if(!cancel){
      const released=await client.query("UPDATE abc_private.participant_abc_inventory_reservations SET status='CONSUMED',updated_at=clock_timestamp() WHERE cycle_id=$1 AND status='ACTIVE'",[input.cycleId]);
      if(released.rowCount!==1) throw new Error("ABC_INVENTORY_RESERVATION_MISSING");
    }
    await client.query(
      `UPDATE abc_private.participant_abc_cycle_state SET status=$2,return_log_index=$3,return_block_number=$4,return_block_timestamp=$5,
       settled_at=CASE WHEN $2='SETTLED' THEN clock_timestamp() ELSE settled_at END,
       cancelled_at=CASE WHEN $2='CANCELLED' THEN clock_timestamp() ELSE cancelled_at END,updated_at=clock_timestamp()
       WHERE cycle_id=$1`,
      [input.cycleId,cancel?"CANCELLED":"SETTLED",input.logIndex,input.blockNumber.toString(),input.blockTimestamp]);
  });
}


/** Persists only a receipt independently verified as a finalized Pons ABC-to-USDG sale. */
export async function recordFinalizedParticipantAbcSale(input:{
  pool:SqlPool;cycleId:string;walletAddress:string;transactionHash:string;saleLogIndex:number;
  abcSpentAtomic:bigint;usdGReceivedAtomic:bigint;executionCostUsdGAtomic:bigint;
  blockNumber:bigint;blockTimestamp:Date;
}):Promise<void>{
  validateEvent({transactionHash:input.transactionHash,logIndex:input.saleLogIndex,
    blockNumber:input.blockNumber,blockTimestamp:input.blockTimestamp});
  atomic(input.abcSpentAtomic,"SALE_ABC_SPENT");
  atomic(input.usdGReceivedAtomic,"SALE_USDG_RECEIVED");
  if(input.executionCostUsdGAtomic<0n||!UUID.test(input.cycleId)||!ADDRESS.test(input.walletAddress))
    throw new Error("INVALID_VERIFIED_ABC_SALE");
  await transaction(input.pool,async(client)=>{
    const r=await client.query<{status:AbcCycleStatus;wallet_address:string;return_amount_abc_atomic:string|null;return_block_number:string|null}>(
      "SELECT status,lower(wallet_address) AS wallet_address,return_amount_abc_atomic::text,return_block_number::text FROM abc_private.participant_abc_cycle_state WHERE cycle_id=$1 FOR UPDATE",
      [input.cycleId]);
    const row=r.rows[0];
    if(!row||row.status!=="SETTLED"||row.wallet_address!==input.walletAddress.toLowerCase()||
       !row.return_amount_abc_atomic||!row.return_block_number||input.blockNumber<=BigInt(row.return_block_number)||
       input.abcSpentAtomic>BigInt(row.return_amount_abc_atomic))
      throw new Error("ABC_SALE_REQUIRES_SETTLED_PARTICIPANT_RETURN");
    await client.query(
      `UPDATE abc_private.participant_abc_cycle_state
          SET sale_transaction_hash=$2,sale_log_index=$3,sale_abc_spent_atomic=$4,
              sale_usdg_received_atomic=$5,sale_execution_cost_usdg_atomic=$6,
              sale_block_number=$7,sale_block_timestamp=$8,sale_verified_at=clock_timestamp(),
              updated_at=clock_timestamp()
        WHERE cycle_id=$1 AND sale_verified_at IS NULL`,
      [input.cycleId,input.transactionHash.toLowerCase(),input.saleLogIndex,input.abcSpentAtomic.toString(),
       input.usdGReceivedAtomic.toString(),input.executionCostUsdGAtomic.toString(),input.blockNumber.toString(),input.blockTimestamp]);
  });
}
