import type { SqlPool } from "./quote-issuer.js";

interface AuditRow {
  creator_fees_received_usdg: string;
  buyback_available_usdg: string;
  buyback_committed_usdg: string;
  buyback_spent_usdg: string;
  operations_retained_usdg: string;
  ledger_creator_fees: string;
  ledger_buyback_available: string;
  ledger_buyback_committed: string;
  ledger_buyback_spent: string;
  ledger_operations_retained: string;
  receipt_total: string;
  active_reservation_total: string;
  consumed_reservation_total: string;
  expired_active_reservations: string;
  quote_reservation_state_mismatches: string;
}

export interface TreasuryReconciliation {
  creatorFeesReceivedUsdG: bigint;
  buybackAvailableUsdG: bigint;
  buybackCommittedUsdG: bigint;
  buybackSpentUsdG: bigint;
  operationsRetainedUsdG: bigint;
  ledger: {
    creatorFeesReceivedUsdG: bigint;
    buybackAvailableUsdG: bigint;
    buybackCommittedUsdG: bigint;
    buybackSpentUsdG: bigint;
    operationsRetainedUsdG: bigint;
  };
  receiptTotalUsdG: bigint;
  activeReservationTotalUsdG: bigint;
  consumedReservationTotalUsdG: bigint;
  expiredActiveReservations: number;
  quoteReservationStateMismatches: number;
  checks: {
    creatorFeesMatchLedger: boolean;
    creatorFeesMatchReceipts: boolean;
    availableMatchesLedger: boolean;
    committedMatchesLedger: boolean;
    committedMatchesActiveReservations: boolean;
    spentMatchesLedger: boolean;
    operationsRetainedMatchesLedger: boolean;
    spentMatchesConsumedReservations: boolean;
    noExpiredActiveReservations: boolean;
    quoteReservationStatesMatch: boolean;
  };
  reconciled: boolean;
}

/**
 * Read-only treasury audit. It never changes balances, reservations, quotes,
 * or ledger entries. A mismatch must be investigated; it is not auto-repaired.
 */
export async function readTreasuryReconciliation(pool: SqlPool): Promise<TreasuryReconciliation> {
  const client = await pool.connect();
  try {
    const result = await client.query<AuditRow>(
      `SELECT
         t.creator_fees_received_usdg::text,
         t.buyback_available_usdg::text,
         t.buyback_committed_usdg::text,
         t.buyback_spent_usdg::text,
         t.operations_retained_usdg::text,
         COALESCE((SELECT sum(delta_usdg_atomic) FROM abc_private.treasury_ledger WHERE account = 'CREATOR_FEES_RECEIVED'), 0)::text AS ledger_creator_fees,
         COALESCE((SELECT sum(delta_usdg_atomic) FROM abc_private.treasury_ledger WHERE account = 'BUYBACK_AVAILABLE'), 0)::text AS ledger_buyback_available,
         COALESCE((SELECT sum(delta_usdg_atomic) FROM abc_private.treasury_ledger WHERE account = 'BUYBACK_COMMITTED'), 0)::text AS ledger_buyback_committed,
         COALESCE((SELECT sum(delta_usdg_atomic) FROM abc_private.treasury_ledger WHERE account = 'BUYBACK_SPENT'), 0)::text AS ledger_buyback_spent,
         COALESCE((SELECT sum(delta_usdg_atomic) FROM abc_private.treasury_ledger WHERE account = 'OPERATIONS_RETAINED'), 0)::text AS ledger_operations_retained,
         COALESCE((SELECT sum(amount_usdg_atomic) FROM abc_private.creator_fee_receipts), 0)::text AS receipt_total,
         COALESCE((SELECT sum(amount_usdg_atomic) FROM abc_private.quote_reservations WHERE status = 'ACTIVE'), 0)::text AS active_reservation_total,
         COALESCE((SELECT sum(amount_usdg_atomic) FROM abc_private.quote_reservations WHERE status = 'CONSUMED'), 0)::text AS consumed_reservation_total,
         (SELECT count(*) FROM abc_private.quote_reservations qr
           JOIN abc_private.quotes q ON q.id = qr.quote_id
          WHERE qr.status = 'ACTIVE' AND q.status = 'ISSUED' AND q.expires_at <= clock_timestamp())::text AS expired_active_reservations,
         (SELECT count(*) FROM abc_private.quotes q
           LEFT JOIN abc_private.quote_reservations qr ON qr.quote_id = q.id
          WHERE qr.id IS NULL
             OR (q.status IN ('ISSUED', 'ACCEPTED') AND qr.status <> 'ACTIVE')
             OR (q.status IN ('EXPIRED', 'CANCELLED') AND qr.status = 'ACTIVE')
             OR (q.status = 'SETTLED' AND qr.status <> 'CONSUMED'))::text AS quote_reservation_state_mismatches
       FROM abc_private.treasury_state t
       WHERE t.singleton = true`,
    );
    const row = result.rows[0];
    if (!row) throw new Error("ABC treasury state is not initialized");

    const amount = (value: string): bigint => BigInt(value);
    const count = (value: string): number => Number(value);
    const creatorFeesReceivedUsdG = amount(row.creator_fees_received_usdg);
    const buybackAvailableUsdG = amount(row.buyback_available_usdg);
    const buybackCommittedUsdG = amount(row.buyback_committed_usdg);
    const buybackSpentUsdG = amount(row.buyback_spent_usdg);
    const operationsRetainedUsdG = amount(row.operations_retained_usdg);
    const ledger = {
      creatorFeesReceivedUsdG: amount(row.ledger_creator_fees),
      buybackAvailableUsdG: amount(row.ledger_buyback_available),
      buybackCommittedUsdG: amount(row.ledger_buyback_committed),
      buybackSpentUsdG: amount(row.ledger_buyback_spent),
      operationsRetainedUsdG: amount(row.ledger_operations_retained),
    };
    const receiptTotalUsdG = amount(row.receipt_total);
    const activeReservationTotalUsdG = amount(row.active_reservation_total);
    const consumedReservationTotalUsdG = amount(row.consumed_reservation_total);
    const expiredActiveReservations = count(row.expired_active_reservations);
    const quoteReservationStateMismatches = count(row.quote_reservation_state_mismatches);
    const checks = {
      creatorFeesMatchLedger: creatorFeesReceivedUsdG === ledger.creatorFeesReceivedUsdG,
      creatorFeesMatchReceipts: creatorFeesReceivedUsdG === receiptTotalUsdG,
      availableMatchesLedger: buybackAvailableUsdG === ledger.buybackAvailableUsdG,
      committedMatchesLedger: buybackCommittedUsdG === ledger.buybackCommittedUsdG,
      committedMatchesActiveReservations: buybackCommittedUsdG === activeReservationTotalUsdG,
      spentMatchesLedger: buybackSpentUsdG === ledger.buybackSpentUsdG,
      operationsRetainedMatchesLedger: operationsRetainedUsdG === ledger.operationsRetainedUsdG,
      spentMatchesConsumedReservations: buybackSpentUsdG === consumedReservationTotalUsdG,
      noExpiredActiveReservations: expiredActiveReservations === 0,
      quoteReservationStatesMatch: quoteReservationStateMismatches === 0,
    };
    return {
      creatorFeesReceivedUsdG, buybackAvailableUsdG, buybackCommittedUsdG, buybackSpentUsdG, operationsRetainedUsdG,
      ledger, receiptTotalUsdG, activeReservationTotalUsdG, consumedReservationTotalUsdG,
      expiredActiveReservations, quoteReservationStateMismatches, checks,
      reconciled: Object.values(checks).every(Boolean),
    };
  } finally {
    client.release();
  }
}
