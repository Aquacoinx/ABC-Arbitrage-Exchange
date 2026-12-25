import { randomUUID } from "node:crypto";
import type { SqlPool } from "./quote-issuer.js";
import { accrueReferralReward } from "./referral-accounting.js";
import { validateSettlementAgainstQuote, type SettlementEvidence } from "../domain/settlement.js";

export interface VerifiedSettlementEvidence extends SettlementEvidence {
  logIndex: number;
}

/**
 * Finalizes a quote only after an injected chain adapter verifies the actual
 * finalized USDG/ABC transfer logs. The verifier is deliberately required:
 * this module has no synthetic/default chain implementation.
 *
 * Referral accrual is invoked only after the settlement transaction commits.
 * If accrual is interrupted, calling accrueReferralReward with the returned
 * settlementId is safe and idempotent.
 */
export async function finalizeVerifiedSettlement(
  pool: SqlPool,
  quoteId: string,
  projectWallet: string,
  verifyFinalizedTransfer: (input: {
    quoteId: string;
    projectWallet: string;
    expectedUsdGAtomic: bigint;
    expectedAbcAtomic: bigint;
  }) => Promise<VerifiedSettlementEvidence>,
): Promise<{
  settlementId: string;
  transactionHash: string;
  referralAccrual: Awaited<ReturnType<typeof accrueReferralReward>>;
}> {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(quoteId)) {
    throw new Error("Valid quote UUID required");
  }
  if (!/^0x[0-9a-fA-F]{40}$/.test(projectWallet)) throw new Error("Valid project wallet required");

  // Read immutable expected terms before the network call; no DB lock is held
  // while waiting for RPC/finality evidence.
  const lookup = await pool.connect();
  let expected: { id: string; trader_id: string; status: string; buyback_amount_usdg_atomic: string; abc_quantity_atomic: string } | undefined;
  try {
    const result = await lookup.query<typeof expected extends undefined ? never : NonNullable<typeof expected>>(
      `SELECT id, trader_id, status, buyback_amount_usdg_atomic::text, abc_quantity_atomic::text
         FROM abc_private.quotes WHERE id=$1`,
      [quoteId],
    );
    expected = result.rows[0];
  } finally { lookup.release(); }
  if (!expected || !["ISSUED", "ACCEPTED"].includes(expected.status)) {
    throw new Error("Quote is missing or is not eligible for settlement");
  }

  const evidence = await verifyFinalizedTransfer({
    quoteId,
    projectWallet: projectWallet.toLowerCase(),
    expectedUsdGAtomic: BigInt(expected.buyback_amount_usdg_atomic),
    expectedAbcAtomic: BigInt(expected.abc_quantity_atomic),
  });
  if (!Number.isSafeInteger(evidence.logIndex) || evidence.logIndex < 0) {
    throw new Error("Verified settlement log index is invalid");
  }
  validateSettlementAgainstQuote(evidence, {
    tradeId: quoteId,
    projectWallet: projectWallet.toLowerCase(),
    usdgPaidAtomic: BigInt(expected.buyback_amount_usdg_atomic),
    abcReceivedAtomic: BigInt(expected.abc_quantity_atomic),
  });
  if (!evidence.transactionHash) throw new Error("Verified transaction hash is missing");
  const transactionHash = evidence.transactionHash;

  const client = await pool.connect();
  let open = false;
  let settlementId = "";
  try {
    await client.query("BEGIN ISOLATION LEVEL READ COMMITTED");
    open = true;
    const locked = await client.query<{
      id: string; trader_id: string; queue_entry_id: string; status: string;
      buyback_amount_usdg_atomic: string; abc_quantity_atomic: string;
      expires_at: Date;
    }>(
      `SELECT id,trader_id,queue_entry_id,status,buyback_amount_usdg_atomic::text,
              abc_quantity_atomic::text,expires_at
         FROM abc_private.quotes WHERE id=$1 FOR UPDATE`,
      [quoteId],
    );
    const quote = locked.rows[0];
    if (!quote || !["ISSUED", "ACCEPTED"].includes(quote.status) ||
        quote.expires_at.getTime() <= Date.now() ||
        quote.buyback_amount_usdg_atomic !== expected.buyback_amount_usdg_atomic ||
        quote.abc_quantity_atomic !== expected.abc_quantity_atomic) {
      throw new Error("Quote changed, expired or was already settled while chain evidence was checked");
    }
    const reservation = await client.query<{ amount_usdg_atomic: string }>(
      `UPDATE abc_private.quote_reservations
          SET status='CONSUMED',resolved_at=clock_timestamp()
        WHERE quote_id=$1 AND status='ACTIVE'
        RETURNING amount_usdg_atomic::text`,
      [quoteId],
    );
    if (reservation.rowCount !== 1 ||
        reservation.rows[0]!.amount_usdg_atomic !== quote.buyback_amount_usdg_atomic) {
      throw new Error("Active quote reservation does not match settlement amount");
    }
    const inserted = await client.query<{ id: string }>(
      `INSERT INTO abc_private.settlements
         (quote_id,trader_id,transaction_hash,log_index,project_paid_usdg_atomic,
          project_received_abc_atomic,finalized)
       VALUES($1,$2,$3,$4,$5,$6,true)
       RETURNING id`,
      [quote.id, quote.trader_id, transactionHash, evidence.logIndex,
       evidence.usdgPaidAtomic.toString(), evidence.abcReceivedAtomic.toString()],
    );
    settlementId = inserted.rows[0]?.id ?? "";
    if (!settlementId) throw new Error("Settlement insert returned no identity");
    const updated = await client.query(
      "UPDATE abc_private.quotes SET status='SETTLED' WHERE id=$1 AND status IN ('ISSUED','ACCEPTED')",
      [quoteId],
    );
    if (updated.rowCount !== 1) throw new Error("Quote status changed during settlement");
    await client.query(
      "UPDATE abc_private.queue_entries SET status='COMPLETED',completed_at=clock_timestamp() WHERE id=$1 AND trader_id=$2 AND status='QUOTED'",
      [quote.queue_entry_id, quote.trader_id],
    );
    const treasury = await client.query(
      `UPDATE abc_private.treasury_state
          SET buyback_committed_usdg=buyback_committed_usdg-$1,
              buyback_spent_usdg=buyback_spent_usdg+$1,
              updated_at=clock_timestamp()
        WHERE singleton=true AND buyback_committed_usdg >= $1
        RETURNING singleton`,
      [quote.buyback_amount_usdg_atomic],
    );
    if (treasury.rowCount !== 1) throw new Error("Committed treasury reserve cannot cover finalized settlement");
    const journalId = randomUUID();
    await client.query(
      `INSERT INTO abc_private.treasury_ledger
         (journal_id,account,delta_usdg_atomic,event_type,reference_id,idempotency_key)
       VALUES
         ($1,'BUYBACK_COMMITTED',$2,'BUYBACK_SETTLEMENT',$3,$4),
         ($1,'BUYBACK_SPENT',$5,'BUYBACK_SETTLEMENT',$3,$6)`,
      [journalId,(-BigInt(quote.buyback_amount_usdg_atomic)).toString(),quoteId,
       "buyback-settlement:"+quoteId+":COMMITTED",quote.buyback_amount_usdg_atomic,
       "buyback-settlement:"+quoteId+":SPENT"],
    );
    await client.query("COMMIT");
    open = false;
  } catch (error) {
    if (open) { try { await client.query("ROLLBACK"); } catch { /* preserve original */ } }
    throw error;
  } finally { client.release(); }

  const referralAccrual = await accrueReferralReward(pool, settlementId);
  return { settlementId, transactionHash, referralAccrual };
}
