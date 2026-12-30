import { randomUUID, timingSafeEqual } from "node:crypto";
import { ARBITRAGE_ALLOCATION_BPS, cumulativeAllocationDelta } from "../domain/fees.js";
import { ABC_PONS_V4_MARKET as market } from "./abc-pons-v4-market.js";
import type { SqlPool } from "./quote-issuer.js";
import type { RpcTransport } from "./pons-v4-readonly-provider.js";

const LAUNCH_TX_HASH = "0xf63f1ca93822146ae0602ab1ec4aac93d5573224a67b123379e128e0bc45e57b";
const HOOK_FEE_TOPIC = "0xc532c43b3423e14ef72748f1c8291238829ca0af8ba9b67975ad1483485a4b4d";
const SWAP_TOPIC = "0x40e9cecb9f5f1f1c5b9c97dec2917b7ee92e57ba5563708daca94dd84ad7112f";
const TRANSFER_TOPIC = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
const CLAIMABLE_SELECTOR = "0xf59e38b7";
const WORD = 64;
const CHAIN_ID = "4663";
// The official Robinhood RPC passed the full launch-to-latest eth_getLogs range in CI.
// Keep a 100k-block ceiling so a backfill uses a few requests rather than hundreds.
const BATCH_BLOCKS = 100_000n;

interface RpcLog {
  address: string;
  topics: string[];
  data: string;
  logIndex: string;
  blockNumber: string;
  transactionHash: string;
}
interface RpcReceipt {
  transactionHash: string;
  status: string;
  from: string;
  to: string;
  blockNumber: string;
  logs: RpcLog[];
}
interface RpcBlock { number: string; timestamp: string; }
function word(data: string, index: number): bigint {
  const value = data.replace(/^0x/, "").slice(index * WORD, (index + 1) * WORD);
  if (value.length !== WORD) throw new Error("Malformed EVM event data");
  return BigInt("0x" + value);
}
function signedWord(data: string, index: number): bigint {
  const value = word(data, index);
  return value >= (1n << 255n) ? value - (1n << 256n) : value;
}
function addressWord(address: string): string {
  return address.slice(2).toLowerCase().padStart(64, "0");
}
function topicAddress(topic: string): string {
  if (!/^0x[0-9a-f]{64}$/i.test(topic)) throw new Error("Malformed ERC-20 indexed address");
  return "0x" + topic.slice(-40).toLowerCase();
}
function hex(value: bigint): string { return "0x" + value.toString(16); }
function asBlock(value: unknown): RpcBlock {
  if (!value || typeof value !== "object") throw new Error("Finalized block unavailable");
  const block = value as RpcBlock;
  if (!block.number || !block.timestamp) throw new Error("Incomplete block response");
  return block;
}
function asReceipt(value: unknown, txHash: string): RpcReceipt {
  if (!value || typeof value !== "object") throw new Error("Transaction receipt unavailable");
  const receipt = value as RpcReceipt;
  if (receipt.transactionHash?.toLowerCase() !== txHash.toLowerCase() ||
      receipt.status !== "0x1" || !receipt.blockNumber || !receipt.from || !receipt.to ||
      !Array.isArray(receipt.logs)) throw new Error("Transaction receipt is unsuccessful or incomplete");
  return receipt;
}
async function readFinalizedBlockNumber(rpc: RpcTransport): Promise<bigint> {
  const finalized = await rpc("eth_getBlockByNumber", ["finalized", false]).catch(() => null);
  if (finalized) return BigInt(asBlock(finalized).number);
  const safe = await rpc("eth_getBlockByNumber", ["safe", false]).catch(() => null);
  if (safe) return BigInt(asBlock(safe).number);
  throw new Error("RPC provides neither finalized nor safe block tags");
}
async function readBlock(rpc: RpcTransport, blockNumber: bigint): Promise<RpcBlock> {
  return asBlock(await rpc("eth_getBlockByNumber", [hex(blockNumber), false]));
}
function absolute(value: bigint): bigint { return value < 0n ? -value : value; }

type AdminAuditAction = "CREATOR_FEE_SCAN" | "CREATOR_FEE_STATUS" | "CREATOR_FEE_CLAIM_RECORD";
type AdminAuditOutcome = "REQUESTED" | "SUCCEEDED" | "FAILED" | "DENIED";

async function appendAdminAuditEvent(pool: SqlPool, event: {
  action: AdminAuditAction;
  actorType: "CENTRAL_WALLET" | "CRON" | "PARTICIPANT" | "UNKNOWN";
  actorWallet: string | null;
  outcome: AdminAuditOutcome;
  requestId: string | null;
  metadata?: Record<string, unknown>;
}): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query(
      `INSERT INTO abc_private.admin_audit_events
         (action,actor_type,actor_wallet,outcome,request_id,metadata)
       VALUES ($1,$2,$3,$4,$5,$6::jsonb)`,
      [event.action, event.actorType, event.actorWallet, event.outcome,
       event.requestId, JSON.stringify(event.metadata ?? {})],
    );
  } finally { client.release(); }
}

async function creatorFeeFromLog(log: RpcLog, receipt: RpcReceipt): Promise<{
  gross: bigint; projectAmount: bigint; feeAmount: bigint; taxAmount: bigint;
}> {
  if (log.address.toLowerCase() !== market.hookAddress ||
      log.topics[0]?.toLowerCase() !== HOOK_FEE_TOPIC ||
      log.topics[1]?.toLowerCase() !== market.poolId.toLowerCase() ||
      receipt.transactionHash.toLowerCase() !== log.transactionHash.toLowerCase() ||
      !receipt.logs.some((entry) => entry.logIndex.toLowerCase() === log.logIndex.toLowerCase() &&
        entry.address.toLowerCase() === market.hookAddress &&
        entry.topics[0]?.toLowerCase() === HOOK_FEE_TOPIC &&
        entry.topics[1]?.toLowerCase() === market.poolId.toLowerCase())) {
    throw new Error("Log is not the configured ABC Pons hook fee event in its transaction receipt");
  }
  const currency = "0x" + log.data.slice(2, 66).slice(24);
  if (currency.toLowerCase() !== market.quoteAssetAddress) throw new Error("Pons fee event currency is not USDG");
  const feeAmount = word(log.data, 1), taxAmount = word(log.data, 2);
  if (feeAmount <= 0n || taxAmount <= 0n) throw new Error("Pons fee event contains an empty fee component");
  const swap = receipt.logs.find((entry) =>
    entry.address.toLowerCase() === market.poolManagerAddress &&
    entry.topics[0]?.toLowerCase() === SWAP_TOPIC &&
    entry.topics[1]?.toLowerCase() === market.poolId.toLowerCase()
  );
  if (!swap) throw new Error("Pons fee event has no matching ABC/USDG PoolManager swap in its receipt");
  const amount0 = signedWord(swap.data, 0), amount1 = signedWord(swap.data, 1);
  if (amount0 === 0n || amount1 === 0n) throw new Error("PoolManager swap amounts are empty");
  const totalFee = feeAmount + taxAmount;
  const gross = (totalFee * 10_000n + 150n) / 300n;
  const expectedBaseFee = gross * 100n / 10_000n;
  const expectedCreatorTax = gross * 200n / 10_000n;
  if (gross <= 0n || absolute(expectedBaseFee - feeAmount) > 2n ||
      absolute(expectedCreatorTax - taxAmount) > 2n) {
    throw new Error("Pons hook fee event does not match the approved 1% + 2% fee schedule");
  }
  const ponsShare = feeAmount * 3_000n / 10_000n;
  const projectAmount = taxAmount + feeAmount - ponsShare;
  const expectedProject = gross * 270n / 10_000n;
  if (absolute(projectAmount - expectedProject) > 3n) {
    throw new Error("Pons creator fee event does not match the approved 2.70% project share");
  }
  return { gross, projectAmount, feeAmount, taxAmount };
}

export interface CreatorFeeScanResult {
  scannedFromBlock: string | null;
  scannedToBlock: string;
  finalizedBlockNumber: string;
  hookFeeEvents: number;
  insertedReceipts: number;
  insertedCreatorFeesUsdGAtomic: string;
}

export async function scanFinalizedCreatorFeeEvents(
  pool: SqlPool,
  rpc: RpcTransport,
  throughBlock?: bigint,
): Promise<CreatorFeeScanResult> {
  const finalizedBlock = await readFinalizedBlockNumber(rpc);
  const targetBlock = throughBlock !== undefined && throughBlock < finalizedBlock ? throughBlock : finalizedBlock;
  const client = await pool.connect();
  let open = false;
  try {
    await client.query("BEGIN ISOLATION LEVEL READ COMMITTED"); open = true;
    const state = await client.query<{ last_scanned_block: string }>(
      "SELECT last_scanned_block::text FROM abc_private.creator_fee_scan_state WHERE singleton=true FOR UPDATE",
    );
    if (!state.rows[0]) throw new Error("Creator fee scan state is not initialized");
    const lastScanned = BigInt(state.rows[0].last_scanned_block);
    let fromBlock: bigint;
    if (lastScanned === 0n) {
      const launch = asReceipt(await rpc("eth_getTransactionReceipt", [LAUNCH_TX_HASH]), LAUNCH_TX_HASH);
      fromBlock = BigInt(launch.blockNumber);
    } else fromBlock = lastScanned + 1n;
    if (targetBlock < fromBlock) {
      await client.query("COMMIT"); open = false;
      return { scannedFromBlock: null, scannedToBlock: lastScanned.toString(), finalizedBlockNumber: finalizedBlock.toString(), hookFeeEvents: 0, insertedReceipts: 0, insertedCreatorFeesUsdGAtomic: "0" };
    }

    const receiptCache = new Map<string, RpcReceipt>();
    let eventCount = 0, insertedCount = 0, insertedAmount = 0n;
    for (let chunkStart = fromBlock; chunkStart <= targetBlock; chunkStart += BATCH_BLOCKS) {
      const chunkEnd = chunkStart + BATCH_BLOCKS - 1n < targetBlock ? chunkStart + BATCH_BLOCKS - 1n : targetBlock;
      const logsRaw = await rpc("eth_getLogs", [{
        address: market.hookAddress,
        fromBlock: hex(chunkStart),
        toBlock: hex(chunkEnd),
        topics: [HOOK_FEE_TOPIC, market.poolId],
      }]);
      if (!Array.isArray(logsRaw)) throw new Error("RPC returned an invalid hook log collection");
      const logs = logsRaw as RpcLog[];
      for (const log of logs) {
        eventCount++;
        const txHash = log.transactionHash.toLowerCase();
        let receipt = receiptCache.get(txHash);
        if (!receipt) {
          receipt = asReceipt(await rpc("eth_getTransactionReceipt", [txHash]), txHash);
          receiptCache.set(txHash, receipt);
        }
        if (BigInt(receipt.blockNumber) !== BigInt(log.blockNumber) ||
            BigInt(receipt.blockNumber) > finalizedBlock) throw new Error("Hook fee event is not in a finalized matching receipt");
        const fee = await creatorFeeFromLog(log, receipt);
        const index = Number(BigInt(log.logIndex));
        if (!Number.isSafeInteger(index) || index < 0) throw new Error("Invalid hook fee log index");
        const inserted = await client.query<{ id: string }>(
          `INSERT INTO abc_private.creator_fee_receipts (
             chain_id,transaction_hash,log_index,recipient_wallet,
             gross_trade_usdg_atomic,amount_usdg_atomic,fee_bps,total_fee_bps,
             pons_protocol_fee_bps,eligible_abc_trade,finalized,block_number
           ) VALUES ('4663',$1,$2,$3,$4,$5,270,300,30,true,true,$6)
           ON CONFLICT (chain_id,transaction_hash,log_index) DO NOTHING
           RETURNING id`,
          [txHash, index, market.centralWallet, fee.gross.toString(), fee.projectAmount.toString(), BigInt(log.blockNumber).toString()],
        );
        if (inserted.rowCount) {
          insertedCount += 1;
          insertedAmount += fee.projectAmount;
        }
      }
      await client.query(
        "UPDATE abc_private.creator_fee_scan_state SET last_scanned_block=$1,updated_at=clock_timestamp() WHERE singleton=true",
        [chunkEnd.toString()],
      );
    }
    await client.query("COMMIT"); open = false;
    return {
      scannedFromBlock: fromBlock.toString(),
      scannedToBlock: targetBlock.toString(),
      finalizedBlockNumber: finalizedBlock.toString(),
      hookFeeEvents: eventCount,
      insertedReceipts: insertedCount,
      insertedCreatorFeesUsdGAtomic: insertedAmount.toString(),
    };
  } catch (error) {
    if (open) { try { await client.query("ROLLBACK"); } catch { /* preserve original error */ } }
    throw error;
  } finally { client.release(); }
}

async function readFeeEscrowClaimable(rpc: RpcTransport, blockTag: bigint | "latest"): Promise<bigint> {
  const data = CLAIMABLE_SELECTOR + addressWord(market.centralWallet) + addressWord(market.quoteAssetAddress);
  const result = await rpc("eth_call", [{ to: market.feeEscrowAddress, data }, typeof blockTag === "bigint" ? hex(blockTag) : blockTag]);
  if (typeof result !== "string" || !/^0x[0-9a-f]{64}$/i.test(result)) throw new Error("Fee escrow claimable getter returned invalid data");
  return BigInt(result);
}

export interface CreatorFeeClaimResult {
  claimReceiptId: string;
  transactionHash: string;
  amountUsdGAtomic: string;
  buybackAllocationUsdGAtomic: string;
  operationsAllocationUsdGAtomic: string;
  claimableBeforeUsdGAtomic?: string;
  claimableAfterUsdGAtomic?: string;
  alreadyRecorded?: boolean;
}

export async function verifyAndRecordCreatorFeeClaim(
  pool: SqlPool,
  rpc: RpcTransport,
  transactionHash: string,
): Promise<CreatorFeeClaimResult> {
  if (!/^0x[0-9a-f]{64}$/i.test(transactionHash)) throw new Error("Invalid fee escrow claim transaction hash");
  const txHash = transactionHash.toLowerCase();
  const receipt = asReceipt(await rpc("eth_getTransactionReceipt", [txHash]), txHash);
  if (receipt.from.toLowerCase() !== market.centralWallet || receipt.to.toLowerCase() !== market.feeEscrowAddress) {
    throw new Error("Fee claim transaction must be sent by the configured central wallet to the configured fee escrow");
  }
  const blockNumber = BigInt(receipt.blockNumber);
  if (blockNumber <= 0n || blockNumber > await readFinalizedBlockNumber(rpc)) {
    throw new Error("Fee claim transaction has not reached finalized chain state");
  }
  const block = await readBlock(rpc, blockNumber);
  if (BigInt(block.timestamp) <= 0n) throw new Error("Fee claim block timestamp is invalid");
  const transfers = receipt.logs.filter((log) =>
    log.address.toLowerCase() === market.quoteAssetAddress &&
    log.topics[0]?.toLowerCase() === TRANSFER_TOPIC &&
    log.topics.length >= 3 &&
    topicAddress(log.topics[1]!) === market.feeEscrowAddress &&
    topicAddress(log.topics[2]!) === market.centralWallet
  );
  if (transfers.length !== 1) throw new Error("Fee claim receipt must contain exactly one USDG transfer from fee escrow to central wallet");
  const transferAmount = word(transfers[0]!.data, 0);
  if (transferAmount <= 0n) throw new Error("Fee claim USDG transfer amount is zero");
  const logIndex = Number(BigInt(transfers[0]!.logIndex));
  if (!Number.isSafeInteger(logIndex) || logIndex < 0) throw new Error("Invalid fee claim transfer log index");

  // Idempotent replay must not require archive-state access. Validate the raw
  // finalized receipt first, then return the already committed accounting row.
  const existingClient = await pool.connect();
  try {
    const existing = await existingClient.query<{
      id: string; amount_usdg_atomic: string;
      buyback_allocation_usdg_atomic: string | null;
      operations_allocation_usdg_atomic: string | null;
    }>(
      `SELECT c.id,c.amount_usdg_atomic::text,
              (SELECT delta_usdg_atomic::text FROM abc_private.treasury_ledger
                WHERE reference_id=c.id AND account='BUYBACK_AVAILABLE' AND event_type='RESERVE_ALLOCATION') AS buyback_allocation_usdg_atomic,
              (SELECT delta_usdg_atomic::text FROM abc_private.treasury_ledger
                WHERE reference_id=c.id AND account='OPERATIONS_RETAINED' AND event_type='RESERVE_ALLOCATION') AS operations_allocation_usdg_atomic
         FROM abc_private.creator_fee_claim_receipts c
        WHERE c.chain_id=$1 AND c.transaction_hash=$2 AND c.log_index=$3`,
      [CHAIN_ID, txHash, logIndex],
    );
    if (existing.rows[0]) {
      if (BigInt(existing.rows[0].amount_usdg_atomic) !== transferAmount) {
        throw new Error("Recorded fee claim amount differs from its finalized USDG transfer");
      }
      const amount = BigInt(existing.rows[0].amount_usdg_atomic);
      const buyback = existing.rows[0].buyback_allocation_usdg_atomic === null
        ? null : BigInt(existing.rows[0].buyback_allocation_usdg_atomic);
      const operations = existing.rows[0].operations_allocation_usdg_atomic === null
        ? null : BigInt(existing.rows[0].operations_allocation_usdg_atomic);
      if (buyback === null || operations === null || buyback + operations !== amount) {
        throw new Error("Recorded fee claim is missing its exact 80/20 allocation ledger entries");
      }
      return {
        claimReceiptId: existing.rows[0].id, transactionHash: txHash,
        amountUsdGAtomic: amount.toString(),
        buybackAllocationUsdGAtomic: buyback.toString(),
        operationsAllocationUsdGAtomic: operations.toString(),
        alreadyRecorded: true,
      };
    }
  } finally { existingClient.release(); }

  const scan = await scanFinalizedCreatorFeeEvents(pool, rpc, blockNumber);
  if (BigInt(scan.scannedToBlock) < blockNumber) throw new Error("Creator fee accrual scanner has not reached the claim block");
  const previousBlock = blockNumber - 1n;
  const [claimableBefore, claimableAfter] = await Promise.all([
    readFeeEscrowClaimable(rpc, previousBlock),
    readFeeEscrowClaimable(rpc, blockNumber),
  ]);
  const client = await pool.connect();
  let open = false;
  try {
    await client.query("BEGIN ISOLATION LEVEL READ COMMITTED"); open = true;
    const sameBlockAccrual = await client.query<{ amount: string }>(
      "SELECT COALESCE(sum(amount_usdg_atomic),0)::text AS amount FROM abc_private.creator_fee_receipts WHERE block_number=$1 AND finalized=true",
      [blockNumber.toString()],
    );
    if (claimableBefore + BigInt(sameBlockAccrual.rows[0]?.amount ?? "0") - claimableAfter !== transferAmount) {
      throw new Error("Fee escrow claimable balance change does not match the finalized USDG transfer");
    }
    const treasuryState = await client.query<{ creator_fees_received_usdg: string }>(
      "SELECT creator_fees_received_usdg::text FROM abc_private.treasury_state WHERE singleton=true FOR UPDATE",
    );
    if (!treasuryState.rows[0]) throw new Error("Treasury state is not initialized");
    const previousCreatorFeesReceived = BigInt(treasuryState.rows[0].creator_fees_received_usdg);
    const unclaimed = await client.query<{ amount: string }>(
      `SELECT (COALESCE((SELECT sum(amount_usdg_atomic) FROM abc_private.creator_fee_receipts WHERE recipient_wallet=$1 AND finalized=true),0)
              - COALESCE((SELECT sum(amount_usdg_atomic) FROM abc_private.creator_fee_claim_receipts WHERE recipient_wallet=$1 AND finalized=true),0))::text AS amount`,
      [market.centralWallet],
    );
    const unclaimedAmount = BigInt(unclaimed.rows[0]?.amount ?? "0");
    if (transferAmount > unclaimedAmount) throw new Error("Claimed USDG exceeds unclaimed finalized Pons creator-fee accrual");
    const inserted = await client.query<{ id: string }>(
      `INSERT INTO abc_private.creator_fee_claim_receipts
         (chain_id,transaction_hash,log_index,recipient_wallet,amount_usdg_atomic,block_number,finalized)
       VALUES ($1,$2,$3,$4,$5,$6,true)
       ON CONFLICT (chain_id,transaction_hash,log_index) DO NOTHING
       RETURNING id`,
      [CHAIN_ID, txHash, logIndex, market.centralWallet, transferAmount.toString(), blockNumber.toString()],
    );
    const claimReceiptId = inserted.rows[0]?.id;
    if (!claimReceiptId) throw new Error("Fee claim receipt was concurrently recorded");
    const buybackAllocation = cumulativeAllocationDelta(previousCreatorFeesReceived, transferAmount);
    const operationsAllocation = transferAmount - buybackAllocation;
    const treasury = await client.query(
      `UPDATE abc_private.treasury_state
          SET creator_fees_received_usdg=creator_fees_received_usdg+$1,
              buyback_available_usdg=buyback_available_usdg+$2,
              operations_retained_usdg=operations_retained_usdg+$3,
              updated_at=clock_timestamp()
        WHERE singleton=true RETURNING singleton`,
      [transferAmount.toString(), buybackAllocation.toString(), operationsAllocation.toString()],
    );
    if (treasury.rowCount !== 1) throw new Error("Treasury state update failed for finalized creator-fee receipt");
    const journalId = randomUUID();
    await client.query(
      `INSERT INTO abc_private.treasury_ledger
         (journal_id,account,delta_usdg_atomic,event_type,reference_id,idempotency_key)
       VALUES
         ($1,'CREATOR_FEES_RECEIVED',$2,'CREATOR_FEE_RECEIPT',$3,$4),
         ($1,'BUYBACK_AVAILABLE',$5,'RESERVE_ALLOCATION',$3,$6),
         ($1,'OPERATIONS_RETAINED',$7,'RESERVE_ALLOCATION',$3,$8)`,
      [
        journalId, transferAmount.toString(), claimReceiptId,
        `creator-fee-claim:${claimReceiptId}:CREATOR_FEES_RECEIVED`,
        buybackAllocation.toString(), `creator-fee-claim:${claimReceiptId}:BUYBACK_AVAILABLE`,
        operationsAllocation.toString(), `creator-fee-claim:${claimReceiptId}:OPERATIONS_RETAINED`,
      ],
    );
    await client.query("COMMIT"); open = false;
    return {
      claimReceiptId, transactionHash: txHash,
      amountUsdGAtomic: transferAmount.toString(),
      buybackAllocationUsdGAtomic: buybackAllocation.toString(),
      operationsAllocationUsdGAtomic: operationsAllocation.toString(),
      claimableBeforeUsdGAtomic: claimableBefore.toString(),
      claimableAfterUsdGAtomic: claimableAfter.toString(),
    };
  } catch (error) {
    if (open) { try { await client.query("ROLLBACK"); } catch { /* preserve original error */ } }
    throw error;
  } finally { client.release(); }
}


const indexedAddressTopic = (address: string) => "0x" + addressWord(address);
const TRANSFER_FROM_ESCROW_TO_TREASURY_TOPICS = [
  TRANSFER_TOPIC,
  indexedAddressTopic(market.feeEscrowAddress),
  indexedAddressTopic(market.centralWallet),
];

/**
 * Daily cron reconciliation for fee-escrow claims sent to the configured
 * central wallet. It discovers only finalized USDG Transfer logs emitted by
 * the configured USDG token, then reuses the full receipt/claimable/accrual
 * verifier and atomic treasury journal writer above. It never submits txs.
 */
export async function reconcileFinalizedCentralWalletFeeClaims(
  pool: SqlPool,
  rpc: RpcTransport,
): Promise<{
  scannedToBlock: string;
  claimSearchFromBlock: string;
  finalizedBlockNumber: string;
  discoveredClaims: number;
  reconciledClaims: CreatorFeeClaimResult[];
}> {
  const scan = await scanFinalizedCreatorFeeEvents(pool, rpc);
  const finalizedBlock = BigInt(scan.finalizedBlockNumber);
  const launchReceipt = asReceipt(
    await rpc("eth_getTransactionReceipt", [LAUNCH_TX_HASH]),
    LAUNCH_TX_HASH,
  );
  const launchBlock = BigInt(launchReceipt.blockNumber);
  const client = await pool.connect();
  let fromBlock: bigint;
  try {
    const latest = await client.query<{ block_number: string | null }>(
      "SELECT max(block_number)::text AS block_number FROM abc_private.creator_fee_claim_receipts WHERE chain_id=$1 AND recipient_wallet=$2 AND finalized=true",
      [CHAIN_ID, market.centralWallet],
    );
    const lastClaimBlock = latest.rows[0]?.block_number;
    // Re-read the last claimed block inclusively so another claim in the same
    // block is not skipped. Receipt/log unique keys make this idempotent.
    fromBlock = lastClaimBlock ? BigInt(lastClaimBlock) : launchBlock;
  } finally {
    client.release();
  }
  if (fromBlock > finalizedBlock) {
    return {
      scannedToBlock: scan.scannedToBlock,
      claimSearchFromBlock: fromBlock.toString(),
      finalizedBlockNumber: finalizedBlock.toString(),
      discoveredClaims: 0,
      reconciledClaims: [],
    };
  }
  const candidateLogs: RpcLog[] = [];
  for (let start = fromBlock; start <= finalizedBlock; start += BATCH_BLOCKS) {
    const end = start + BATCH_BLOCKS - 1n < finalizedBlock ? start + BATCH_BLOCKS - 1n : finalizedBlock;
    const result = await rpc("eth_getLogs", [{
      address: market.quoteAssetAddress,
      fromBlock: hex(start),
      toBlock: hex(end),
      topics: TRANSFER_FROM_ESCROW_TO_TREASURY_TOPICS,
    }]);
    if (!Array.isArray(result)) throw new Error("RPC returned an invalid fee-escrow transfer log collection");
    for (const item of result as RpcLog[]) {
      if (item.address.toLowerCase() !== market.quoteAssetAddress ||
          item.topics[0]?.toLowerCase() !== TRANSFER_TOPIC ||
          item.topics[1]?.toLowerCase() !== indexedAddressTopic(market.feeEscrowAddress) ||
          item.topics[2]?.toLowerCase() !== indexedAddressTopic(market.centralWallet)) {
        throw new Error("RPC returned a fee-claim log outside the exact USDG escrow-to-treasury filter");
      }
      if (BigInt(item.blockNumber) <= finalizedBlock) candidateLogs.push(item);
    }
  }
  candidateLogs.sort((a, b) => {
    const blockDifference = BigInt(a.blockNumber) - BigInt(b.blockNumber);
    if (blockDifference !== 0n) return blockDifference < 0n ? -1 : 1;
    const indexDifference = BigInt(a.logIndex) - BigInt(b.logIndex);
    return indexDifference < 0n ? -1 : indexDifference > 0n ? 1 : 0;
  });
  // Historical eth_call is block-granular on this RPC. If multiple candidate
  // claims share a block, the before/after claimable-balance delta cannot be
  // attributed safely to each transaction, so fail closed rather than guess.
  const claimsPerBlock = new Map<string, number>();
  for (const log of candidateLogs) {
    const block = BigInt(log.blockNumber).toString();
    claimsPerBlock.set(block, (claimsPerBlock.get(block) ?? 0) + 1);
  }
  if ([...claimsPerBlock.values()].some((count) => count > 1)) {
    throw new Error("Multiple escrow claims in one block require transaction-index historical state; automatic reconciliation paused safely");
  }
  const reconciledClaims: CreatorFeeClaimResult[] = [];
  for (const log of candidateLogs) {
    if (!/^0x[0-9a-f]{64}$/i.test(log.transactionHash) ||
        !/^0x[0-9a-f]+$/i.test(log.data)) {
      throw new Error("Malformed escrow-to-treasury USDG transfer log");
    }
    const amount = word(log.data, 0);
    if (amount <= 0n) throw new Error("Escrow-to-treasury transfer has zero USDG amount");
    // verifyAndRecordCreatorFeeClaim fetches the complete raw receipt and
    // independently checks sender, destination, finalized status, exactly one
    // matching Transfer, historical escrow claimable delta, accrued-fee cap,
    // idempotency, and all three ledger writes in one DB transaction.
    reconciledClaims.push(
      await verifyAndRecordCreatorFeeClaim(pool, rpc, log.transactionHash),
    );
  }
  return {
    scannedToBlock: scan.scannedToBlock,
    claimSearchFromBlock: fromBlock.toString(),
    finalizedBlockNumber: finalizedBlock.toString(),
    discoveredClaims: candidateLogs.length,
    reconciledClaims,
  };
}

export function createCreatorFeeReconciliationHandler(dependencies: {
  pool: SqlPool;
  rpc: RpcTransport | null;
  secret: string | null;
  verifyIdentity: (token: string) => Promise<{ id: string; walletAddress: string } | null>;
}) {
  return async function handleCreatorFeeReconciliation(request: Request): Promise<Response> {
    const json = (status: number, body: Record<string, unknown>) =>
      new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });
    if (request.method !== "POST" && request.method !== "GET") return json(405, { error: "METHOD_NOT_ALLOWED" });
    if (!dependencies.rpc) return json(503, { error: "CREATOR_FEE_RECONCILIATION_NOT_CONFIGURED" });
    const authorization = request.headers.get("authorization") ?? "";
    const cronToken = authorization.match(/^Bearer\s+(.+)$/i)?.[1] ?? "";
    const cronAuthorized = !!dependencies.secret && cronToken.length === dependencies.secret.length &&
      timingSafeEqual(Buffer.from(cronToken, "utf8"), Buffer.from(dependencies.secret, "utf8"));
    const identityToken = cronAuthorized ? null : cronToken;
    const identity = identityToken ? await dependencies.verifyIdentity(identityToken) : null;
    const adminAuthorized = identity?.walletAddress.toLowerCase() === market.centralWallet;
    let body: Record<string, unknown>;
    if (request.method === "GET") {
      body = { action: "scan" };
    } else {
      try {
        const parsed = await request.json();
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return json(400, { error: "INVALID_REQUEST_BODY" });
        body = parsed as Record<string, unknown>;
      } catch { return json(400, { error: "INVALID_JSON" }); }
    }
    const requestIdHeader = request.headers.get("x-request-id") ?? "";
    const requestId = /^[A-Za-z0-9._:-]{1,128}$/.test(requestIdHeader) ? requestIdHeader : null;
    const actorType = cronAuthorized ? "CRON" : adminAuthorized ? "CENTRAL_WALLET" : identity ? "PARTICIPANT" : "UNKNOWN";
    const actorWallet = identity ? identity.walletAddress.toLowerCase() : null;
    const audit = (action: AdminAuditAction, outcome: AdminAuditOutcome, metadata: Record<string, unknown> = {}) =>
      appendAdminAuditEvent(dependencies.pool, { action, actorType, actorWallet, outcome, requestId, metadata });
    const runAudited = async <T>(
      action: AdminAuditAction,
      operation: () => Promise<T>,
      successMetadata: (result: T) => Record<string, unknown> = () => ({}),
    ): Promise<T> => {
      await audit(action, "REQUESTED");
      let result: T;
      try {
        result = await operation();
      } catch (error) {
        try { await audit(action, "FAILED", { errorType: error instanceof Error ? error.name : "Error" }); }
        catch { /* retain the original operation failure; the REQUESTED event remains durable */ }
        throw error;
      }
      await audit(action, "SUCCEEDED", successMetadata(result));
      return result;
    };
    try {
      if (body.action === "scan") {
        if (!cronAuthorized && !adminAuthorized) {
          if (identity) await audit("CREATOR_FEE_SCAN", "DENIED", { reason: "AUTHORIZED_IDENTITY_NOT_CENTRAL_TREASURY" });
          return json(401, { error: "CENTRAL_TREASURY_AUTH_REQUIRED" });
        }
        const result = await runAudited("CREATOR_FEE_SCAN",
          () => reconcileFinalizedCentralWalletFeeClaims(dependencies.pool, dependencies.rpc!),
          (value) => ({ scannedToBlock: value.scannedToBlock,
            discoveredClaims: value.discoveredClaims,
            reconciledClaims: value.reconciledClaims.length }));
        return json(200, { status: "SCANNED_AND_CLAIMS_RECONCILED", ...result });
      }
      if (body.action === "claim" && typeof body.transactionHash === "string") {
        if (!adminAuthorized) {
          if (identity) await audit("CREATOR_FEE_CLAIM_RECORD", "DENIED", { reason: "AUTHORIZED_IDENTITY_NOT_CENTRAL_TREASURY" });
          return json(401, { error: "CENTRAL_TREASURY_AUTH_REQUIRED" });
        }
        const result = await runAudited("CREATOR_FEE_CLAIM_RECORD",
          () => verifyAndRecordCreatorFeeClaim(dependencies.pool, dependencies.rpc!, body.transactionHash as string),
          (value) => ({ transactionHash: value.transactionHash, amountUsdGAtomic: value.amountUsdGAtomic }));
        return json(200, { status: "CLAIM_RECORDED", ...result });
      }
      if (body.action === "status") {
        if (!adminAuthorized) {
          if (identity) await audit("CREATOR_FEE_STATUS", "DENIED", { reason: "AUTHORIZED_IDENTITY_NOT_CENTRAL_TREASURY" });
          return json(401, { error: "CENTRAL_TREASURY_AUTH_REQUIRED" });
        }
        const result = await runAudited("CREATOR_FEE_STATUS", async () => {
          // Refresh finalized Pons fee events on each authorized Treasury status read.
          // This keeps accrued 80/20 allocations current without waiting for the daily cron or a claim.
          const feeScan = await scanFinalizedCreatorFeeEvents(dependencies.pool, dependencies.rpc!);
          const finalizedBlock = await readFinalizedBlockNumber(dependencies.rpc!);
          let claimableBlockTag: "FINALIZED" | "LATEST_FALLBACK" = "FINALIZED";
          let claimable: bigint;
          try {
            claimable = await readFeeEscrowClaimable(dependencies.rpc!, finalizedBlock);
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            if (!/historical state.*not available|missing trie node|state unavailable/i.test(message)) throw error;
            // Some RPC backends can serve the current state but do not retain
            // the finalized block's historical state. Report the fallback tag
            // explicitly instead of failing the entire treasury status panel.
            claimable = await readFeeEscrowClaimable(dependencies.rpc!, "latest");
            claimableBlockTag = "LATEST_FALLBACK";
          }
          const client = await dependencies.pool.connect();
          try {
            const [treasury, accrued, claimed, operationsReserved, firstClaim, programTransactions] = await Promise.all([
              client.query<{ creator_fees_received_usdg: string; buyback_available_usdg: string; buyback_committed_usdg: string; buyback_spent_usdg: string; operations_retained_usdg: string; buyback_accrued_committed_usdg: string; buyback_accrued_spent_usdg: string }>(
                `SELECT creator_fees_received_usdg::text,buyback_available_usdg::text,
                        buyback_committed_usdg::text,buyback_spent_usdg::text,
                        operations_retained_usdg::text,buyback_accrued_committed_usdg::text,
                        buyback_accrued_spent_usdg::text
                   FROM abc_private.treasury_state WHERE singleton=true`,
              ),
              client.query<{ amount: string }>("SELECT COALESCE(sum(amount_usdg_atomic),0)::text AS amount FROM abc_private.creator_fee_receipts WHERE finalized=true"),
              client.query<{ amount: string }>("SELECT COALESCE(sum(amount_usdg_atomic),0)::text AS amount FROM abc_private.creator_fee_claim_receipts WHERE finalized=true"),
              client.query<{ amount: string }>("SELECT COALESCE(sum(amount_usdg_atomic),0)::text AS amount FROM abc_private.referral_withdrawals WHERE status='RESERVED_FOR_MANUAL_PAYOUT'"),
              client.query<{ first_block: string | null }>("SELECT min(block_number)::text AS first_block FROM abc_private.creator_fee_claim_receipts WHERE finalized=true"),
              client.query<{ transaction_hash: string }>(
                `SELECT transaction_hash FROM abc_private.execution_journal WHERE transaction_hash IS NOT NULL
                 UNION SELECT payout_tx_hash AS transaction_hash FROM abc_private.participant_cycles WHERE payout_tx_hash IS NOT NULL
                 UNION SELECT transaction_hash FROM abc_private.settlements WHERE transaction_hash IS NOT NULL
                 UNION SELECT payout_transaction_hash AS transaction_hash FROM abc_private.referral_withdrawals WHERE payout_transaction_hash IS NOT NULL`,
              ),
            ]);
            const accruedAmount = BigInt(accrued.rows[0]?.amount ?? "0");
            const claimedAmount = BigInt(claimed.rows[0]?.amount ?? "0");
            const accruedBuybackAllocation = accruedAmount * ARBITRAGE_ALLOCATION_BPS / 10_000n;
            const claimedBuybackAllocation = claimedAmount * ARBITRAGE_ALLOCATION_BPS / 10_000n;
            const accruedOperationsAllocation = accruedAmount - accruedBuybackAllocation;
            const accruedBuybackCommitted = BigInt(treasury.rows[0]?.buyback_accrued_committed_usdg ?? "0");
            const accruedBuybackSpent = BigInt(treasury.rows[0]?.buyback_accrued_spent_usdg ?? "0");
            const accruedBuybackBudgetAvailable = accruedBuybackAllocation - accruedBuybackCommitted - accruedBuybackSpent;
            const treasuryRow = treasury.rows[0] ?? null;
            const chainId = BigInt(String(await dependencies.rpc!("eth_chainId", [])));
            if (chainId !== BigInt(market.chainId)) throw new Error("Treasury balance RPC is connected to the wrong EVM chain");
            const balanceData = "0x70a08231" + market.centralWallet.slice(2).toLowerCase().padStart(64, "0");
            const balanceRaw = await dependencies.rpc!("eth_call", [{
              to: market.quoteAssetAddress, data: balanceData,
            }, "latest"]);
            if (typeof balanceRaw !== "string" || !/^0x[0-9a-f]{64}$/i.test(balanceRaw)) {
              throw new Error("Central treasury USDG balance read returned invalid ABI data");
            }
            const onchainBalance = BigInt(balanceRaw);
            const accountedLiquid = treasuryRow
              ? BigInt(treasuryRow.buyback_available_usdg) +
                BigInt(treasuryRow.buyback_committed_usdg) +
                BigInt(treasuryRow.operations_retained_usdg) +
                BigInt(operationsReserved.rows[0]?.amount ?? "0")
              : 0n;
            const shortfall = accountedLiquid > onchainBalance ? accountedLiquid - onchainBalance : 0n;
            const balanceCoversLedger = treasuryRow !== null && onchainBalance >= accountedLiquid;
            const transferTopic = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
            const centralTopic = "0x" + market.centralWallet.slice(2).toLowerCase().padStart(64, "0");
            const firstClaimBlockNumber = firstClaim.rows[0]?.first_block ? BigInt(firstClaim.rows[0].first_block) : null;
            const outgoingLogs = firstClaimBlockNumber === null || firstClaimBlockNumber > finalizedBlock
              ? []
              : await dependencies.rpc!("eth_getLogs", [{
                  address: market.quoteAssetAddress,
                  fromBlock: "0x" + firstClaimBlockNumber.toString(16),
                  toBlock: "0x" + finalizedBlock.toString(16),
                  topics: [transferTopic, centralTopic],
                }]);
            if (!Array.isArray(outgoingLogs)) throw new Error("Central treasury USDG outflow scan returned invalid log data");
            const knownProgramTransactions = new Set(programTransactions.rows
              .map((row) => row.transaction_hash.toLowerCase()));
            const unmatchedOutgoingTransfers = outgoingLogs
              .filter((log): log is { topics: string[]; data: string; transactionHash: string; blockNumber: string } =>
                !!log && Array.isArray(log.topics) && log.topics.length >= 3 &&
                log.topics[0]?.toLowerCase() === transferTopic &&
                log.topics[1]?.toLowerCase() === centralTopic &&
                typeof log.data === "string" && /^0x[0-9a-f]+$/i.test(log.data) &&
                typeof log.transactionHash === "string" && /^0x[0-9a-f]{64}$/i.test(log.transactionHash) &&
                typeof log.blockNumber === "string" && /^0x[0-9a-f]+$/i.test(log.blockNumber)
              )
              .filter((log) => !knownProgramTransactions.has(log.transactionHash.toLowerCase()));
            const unmatchedOutgoingUsdG = unmatchedOutgoingTransfers.reduce((sum, log) => sum + BigInt(log.data), 0n);
            const unmatchedOutgoingTransactionCount = new Set(unmatchedOutgoingTransfers.map((log) => log.transactionHash.toLowerCase())).size;
            const unmatchedOutgoingSummary = unmatchedOutgoingTransfers.slice(-25).map((log) => ({
              transactionHash: log.transactionHash,
              blockNumber: BigInt(log.blockNumber).toString(),
              recipient: "0x" + log.topics[2].slice(-40),
              amountUsdGAtomic: BigInt(log.data).toString(),
            }));
            return {
              status: "TREASURY_STATUS",
              finalizedBlockNumber: finalizedBlock.toString(),
              feeEscrowClaimableBlockTag: claimableBlockTag,
              feeScanScannedToBlock: feeScan.scannedToBlock,
              feeScanInsertedReceipts: feeScan.insertedReceipts,
              feeEscrowClaimableUsdGAtomic: claimable.toString(),
              creatorFeeAccruedUsdGAtomic: accruedAmount.toString(),
              creatorFeeClaimedUsdGAtomic: claimedAmount.toString(),
              creatorFeeUnclaimedUsdGAtomic: (accruedAmount - claimedAmount).toString(),
              buybackAllocationOnAccruedFeesUsdGAtomic: accruedBuybackAllocation.toString(),
              buybackAllocationOnClaimedFeesUsdGAtomic: claimedBuybackAllocation.toString(),
              buybackAllocationOnUnclaimedFeesUsdGAtomic: (accruedBuybackAllocation - claimedBuybackAllocation).toString(),
              operationsAllocationOnAccruedFeesUsdGAtomic: accruedOperationsAllocation.toString(),
              accruedBuybackBudgetAvailableUsdGAtomic: accruedBuybackBudgetAvailable.toString(),
              accruedBuybackBudgetCommittedUsdGAtomic: accruedBuybackCommitted.toString(),
              accruedBuybackBudgetSpentUsdGAtomic: accruedBuybackSpent.toString(),
              treasury: treasuryRow,
              treasuryOnchainUsdGBalanceAtomic: onchainBalance.toString(),
              treasuryLiquidReservesUsdGAtomic: treasuryRow ? accountedLiquid.toString() : null,
              treasuryBalanceShortfallUsdGAtomic: treasuryRow ? shortfall.toString() : null,
              treasuryBalanceCoversLedger: balanceCoversLedger,
              unmatchedOutgoingTransferCount: unmatchedOutgoingTransfers.length,
              unmatchedOutgoingTransactionCount,
              unmatchedOutgoingUsdGAtomic: unmatchedOutgoingUsdG.toString(),
              unmatchedOutgoingTransfers: unmatchedOutgoingSummary,
            };
          } finally { client.release(); }
        }, (value) => ({ finalizedBlockNumber: value.finalizedBlockNumber,
          feeScanScannedToBlock: value.feeScanScannedToBlock,
          feeScanInsertedReceipts: value.feeScanInsertedReceipts,
          feeEscrowClaimableBlockTag: value.feeEscrowClaimableBlockTag,
          feeEscrowClaimableUsdGAtomic: value.feeEscrowClaimableUsdGAtomic,
          creatorFeeAccruedUsdGAtomic: value.creatorFeeAccruedUsdGAtomic,
          creatorFeeClaimedUsdGAtomic: value.creatorFeeClaimedUsdGAtomic,
          buybackAllocationOnAccruedFeesUsdGAtomic: value.buybackAllocationOnAccruedFeesUsdGAtomic,
          buybackAllocationOnUnclaimedFeesUsdGAtomic: value.buybackAllocationOnUnclaimedFeesUsdGAtomic,
          treasuryBalanceCoversLedger: value.treasuryBalanceCoversLedger,
          treasuryBalanceShortfallUsdGAtomic: value.treasuryBalanceShortfallUsdGAtomic }));
        return json(200, result);
      }
      return json(400, { error: "UNSUPPORTED_RECONCILIATION_ACTION" });
    } catch (error) {
      return json(409, { error: "CREATOR_FEE_RECONCILIATION_FAILED", detail: error instanceof Error ? error.message : "Unknown reconciliation error" });
    }
  };
}
