import { randomUUID } from "node:crypto";
import { calculatePonsFeeBreakdown } from "../domain/fees.js";
import type { SqlPool } from "./quote-issuer.js";

export interface VerifiedCreatorFeeReceiptEvidence {
  chainId: number;
  transactionHash: string;
  logIndex: number;
  recipientWallet: string;
  blockNumber: bigint;
  grossTradeUsdGAtomic: bigint;
  totalFeeUsdGAtomic: bigint;
  projectFeeUsdGAtomic: bigint;
  ponsProtocolFeeUsdGAtomic: bigint;
  eligibleAbcTrade: boolean;
  finalized: boolean;
}

export interface CreatorFeeReceiptResult {
  recorded: boolean;
  receiptId: string | null;
  projectFeeUsdGAtomic: bigint;
  buybackAllocatedUsdGAtomic: bigint;
  operationsAllocatedUsdGAtomic: bigint;
}

const EVM_ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const TX_HASH = /^0x[0-9a-fA-F]{64}$/;

/**
 * Persists one already chain-verified, finalized PonsFamily fee receipt.
 *
 * The caller MUST verify the transaction receipt/logs against Robinhood Chain
 * before calling this function. This function performs the accounting checks
 * and atomically credits the 270-bps project receipt: 80% buyback, 20% operations.
 * It never signs, broadcasts, swaps, transfers or pays funds.
 */
export async function recordVerifiedCreatorFeeReceipt(
  pool: SqlPool,
  evidence: VerifiedCreatorFeeReceiptEvidence,
  expectedProjectWallet: string,
): Promise<CreatorFeeReceiptResult> {
  if (evidence.chainId !== 4663) throw new Error("Creator fee receipt must be from Robinhood Chain mainnet");
  if (!TX_HASH.test(evidence.transactionHash) || !Number.isSafeInteger(evidence.logIndex) || evidence.logIndex < 0) {
    throw new Error("Valid finalized transaction hash and log index are required");
  }
  if (!EVM_ADDRESS.test(evidence.recipientWallet) || !EVM_ADDRESS.test(expectedProjectWallet) ||
      evidence.recipientWallet.toLowerCase() !== expectedProjectWallet.toLowerCase()) {
    throw new Error("Creator fee recipient does not match the configured ABC project wallet");
  }
  if (evidence.blockNumber < 0n || evidence.grossTradeUsdGAtomic <= 0n ||
      evidence.totalFeeUsdGAtomic <= 0n || evidence.projectFeeUsdGAtomic <= 0n ||
      evidence.ponsProtocolFeeUsdGAtomic < 0n) {
    throw new Error("Creator fee receipt contains invalid atomic amounts");
  }
  if (evidence.eligibleAbcTrade !== true || evidence.finalized !== true) {
    throw new Error("Only finalized eligible ABC trades can credit creator-fee treasury");
  }

  const fee = calculatePonsFeeBreakdown({
    tradeId: evidence.transactionHash + ":" + evidence.logIndex,
    notionalUsdG: evidence.grossTradeUsdGAtomic,
    eligible: true,
  });
  if (evidence.totalFeeUsdGAtomic !== fee.totalFeeUsdG ||
      evidence.projectFeeUsdGAtomic !== fee.projectRevenueUsdG ||
      evidence.ponsProtocolFeeUsdGAtomic !== fee.ponsProtocolShareUsdG) {
    throw new Error("Observed Pons fee amounts do not match the approved 300/270/30-bps fee model");
  }

  const projectFee = evidence.projectFeeUsdGAtomic;
  const buyback = projectFee * 8_000n / 10_000n;
  const operations = projectFee - buyback;
  const client = await pool.connect();
  let open = false;
  try {
    await client.query("BEGIN ISOLATION LEVEL READ COMMITTED");
    open = true;

    const treasury = await client.query<{ singleton: boolean }>(
      "SELECT singleton FROM abc_private.treasury_state WHERE singleton=true FOR UPDATE",
    );
    if (!treasury.rows[0]) throw new Error("ABC treasury state is not initialized");

    const inserted = await client.query<{ id: string }>(
      `INSERT INTO abc_private.creator_fee_receipts
         (chain_id,transaction_hash,log_index,recipient_wallet,fee_bps,total_fee_bps,
          pons_protocol_fee_bps,gross_trade_usdg_atomic,amount_usdg_atomic,
          eligible_abc_trade,finalized,block_number)
       VALUES ('4663',$1,$2,$3,270,300,30,$4,$5,true,true,$6)
       ON CONFLICT (chain_id,transaction_hash,log_index) DO NOTHING
       RETURNING id`,
      [evidence.transactionHash.toLowerCase(), evidence.logIndex, evidence.recipientWallet.toLowerCase(),
       evidence.grossTradeUsdGAtomic.toString(), projectFee.toString(), evidence.blockNumber.toString()],
    );
    const receipt = inserted.rows[0];
    if (!receipt) {
      await client.query("COMMIT");
      open = false;
      return { recorded: false, receiptId: null, projectFeeUsdGAtomic: projectFee,
        buybackAllocatedUsdGAtomic: 0n, operationsAllocatedUsdGAtomic: 0n };
    }

    const updated = await client.query(
      `UPDATE abc_private.treasury_state
          SET creator_fees_received_usdg=creator_fees_received_usdg+$1,
              buyback_available_usdg=buyback_available_usdg+$2,
              operations_retained_usdg=operations_retained_usdg+$3,
              updated_at=clock_timestamp()
        WHERE singleton=true
        RETURNING singleton`,
      [projectFee.toString(), buyback.toString(), operations.toString()],
    );
    if (updated.rowCount !== 1) throw new Error("ABC treasury balances could not be credited");

    const journalId = randomUUID();
    const prefix = "creator-fee:" + evidence.chainId + ":" +
      evidence.transactionHash.toLowerCase() + ":" + evidence.logIndex;
    await client.query(
      `INSERT INTO abc_private.treasury_ledger
         (journal_id,account,delta_usdg_atomic,event_type,reference_id,idempotency_key)
       VALUES
         ($1,'CREATOR_FEES_RECEIVED',$2,'CREATOR_FEE_RECEIPT',$3,$4),
         ($1,'BUYBACK_AVAILABLE',$5,'RESERVE_ALLOCATION',$3,$6),
         ($1,'OPERATIONS_RETAINED',$7,'RESERVE_ALLOCATION',$3,$8)`,
      [journalId, projectFee.toString(), receipt.id, prefix + ":project",
       buyback.toString(), prefix + ":buyback", operations.toString(), prefix + ":operations"],
    );

    await client.query("COMMIT");
    open = false;
    return { recorded: true, receiptId: receipt.id, projectFeeUsdGAtomic: projectFee,
      buybackAllocatedUsdGAtomic: buyback, operationsAllocatedUsdGAtomic: operations };
  } catch (error) {
    if (open) { try { await client.query("ROLLBACK"); } catch { /* preserve original error */ } }
    throw error;
  } finally {
    client.release();
  }
}
