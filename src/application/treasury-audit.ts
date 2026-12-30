import type { SqlPool } from "./quote-issuer.js";
import { ARBITRAGE_ALLOCATION_BPS } from "../domain/fees.js";

interface AuditRow {
  creator_fees_received_usdg: string;
  buyback_available_usdg: string;
  buyback_committed_usdg: string;
  buyback_spent_usdg: string;
  operations_retained_usdg: string;
  buyback_accrued_committed_usdg: string;
  buyback_accrued_spent_usdg: string;
  active_cycle_reservation_total: string;
  ledger_accrued_committed: string;
  ledger_accrued_spent: string;
  ledger_creator_fees: string;
  ledger_buyback_available: string;
  ledger_buyback_committed: string;
  ledger_buyback_spent: string;
  ledger_operations_retained: string;
  accrued_fee_total: string;
  claimed_fee_total: string;
  operations_payouts_reserved: string;
  operations_payouts_paid: string;
  active_reservation_total: string;
  consumed_reservation_total: string;
  expired_active_reservations: string;
  quote_reservation_state_mismatches: string;
  settlement_record_mismatches: string;
  referral_reward_ledger_mismatches: string;
  referral_withdrawal_ledger_mismatches: string;
}

export interface TreasuryReconciliation {
  creatorFeesReceivedUsdG: bigint;
  creatorFeeAccruedUsdG: bigint;
  creatorFeeClaimedUsdG: bigint;
  unclaimedCreatorFeesUsdG: bigint;
  buybackAllocationOnAccruedCreatorFeesUsdG: bigint;
  buybackAllocationOnClaimedCreatorFeesUsdG: bigint;
  unclaimedBuybackAllocationUsdG: bigint;
  operationsAllocationOnAccruedCreatorFeesUsdG: bigint;
  buybackAvailableUsdG: bigint;
  buybackCommittedUsdG: bigint;
  buybackSpentUsdG: bigint;
  operationsRetainedUsdG: bigint;
  accruedBuybackCommittedUsdG: bigint;
  accruedBuybackSpentUsdG: bigint;
  activeCycleReservationTotalUsdG: bigint;
  operationsPayoutsReservedUsdG: bigint;
  operationsPayoutsPaidUsdG: bigint;
  ledger: {
    creatorFeesReceivedUsdG: bigint;
    buybackAvailableUsdG: bigint;
    buybackCommittedUsdG: bigint;
    buybackSpentUsdG: bigint;
    operationsRetainedUsdG: bigint;
  };
  activeReservationTotalUsdG: bigint;
  consumedReservationTotalUsdG: bigint;
  expiredActiveReservations: number;
  quoteReservationStateMismatches: number;
  settlementRecordMismatches: number;
  referralRewardLedgerMismatches: number;
  referralWithdrawalLedgerMismatches: number;
  onchainTreasuryUsdGBalance?: bigint;
  checks: {
    creatorFeesMatchLedger: boolean;
    creatorFeesMatchClaimReceipts: boolean;
    accruedFeesCoverClaims: boolean;
    inflowsMatchTreasuryBuckets: boolean;
    availableMatchesLedger: boolean;
    committedMatchesLedger: boolean;
    committedMatchesActiveReservations: boolean;
    spentMatchesLedger: boolean;
    operationsRetainedMatchesLedger: boolean;
    spentMatchesConsumedReservations: boolean;
    noExpiredActiveReservations: boolean;
    quoteReservationStatesMatch: boolean;
    settlementRecordsMatch: boolean;
    referralRewardsMatchLedger: boolean;
    referralWithdrawalsMatchOperationsLedger: boolean;
    buybackAllocationMatchesClaimedCreatorFees: boolean;
    operationsAllocationMatchesClaimedCreatorFees: boolean;
    accruedBuybackBudgetCoversCommitments: boolean;
    accruedBuybackCommitmentsMatchActiveCycles: boolean;
    accruedBuybackCommittedMatchesLedger: boolean;
    accruedBuybackSpentMatchesLedger: boolean;
    onchainBalanceCoversAccountedTreasury?: boolean;
  };
  reconciled: boolean;
}

/**
 * Read-only treasury audit. It never changes balances, reservations, quotes,
 * or ledger entries. Accrued creator fees are distinguished from claimed cash:
 * only finalized fee-escrow claims count as treasury inflows.
 */
export async function readTreasuryReconciliation(
  pool: SqlPool,
  onchainTreasuryUsdGBalance?: bigint,
): Promise<TreasuryReconciliation> {
  const client = await pool.connect();
  try {
    const result = await client.query<AuditRow>(
      `SELECT
         t.creator_fees_received_usdg::text,
         t.buyback_available_usdg::text,
         t.buyback_committed_usdg::text,
         t.buyback_spent_usdg::text,
         t.operations_retained_usdg::text,
         t.buyback_accrued_committed_usdg::text,
         t.buyback_accrued_spent_usdg::text,
         COALESCE((SELECT sum(reserved_usdg_atomic) FROM abc_private.participant_cycles
                    WHERE status IN ('RETURN_QUOTED','PAYOUT_QUEUED','CANCEL_PENDING')
                      AND reserved_usdg_atomic IS NOT NULL),0)::text AS active_cycle_reservation_total,
         COALESCE((SELECT sum(delta_usdg_atomic) FROM abc_private.treasury_ledger WHERE account = 'BUYBACK_ACCRUED_COMMITTED'), 0)::text AS ledger_accrued_committed,
         COALESCE((SELECT sum(delta_usdg_atomic) FROM abc_private.treasury_ledger WHERE account = 'BUYBACK_ACCRUED_SPENT'), 0)::text AS ledger_accrued_spent,
         COALESCE((SELECT sum(delta_usdg_atomic) FROM abc_private.treasury_ledger WHERE account = 'CREATOR_FEES_RECEIVED'), 0)::text AS ledger_creator_fees,
         COALESCE((SELECT sum(delta_usdg_atomic) FROM abc_private.treasury_ledger WHERE account = 'BUYBACK_AVAILABLE'), 0)::text AS ledger_buyback_available,
         COALESCE((SELECT sum(delta_usdg_atomic) FROM abc_private.treasury_ledger WHERE account = 'BUYBACK_COMMITTED'), 0)::text AS ledger_buyback_committed,
         COALESCE((SELECT sum(delta_usdg_atomic) FROM abc_private.treasury_ledger WHERE account = 'BUYBACK_SPENT'), 0)::text AS ledger_buyback_spent,
         COALESCE((SELECT sum(delta_usdg_atomic) FROM abc_private.treasury_ledger WHERE account = 'OPERATIONS_RETAINED'), 0)::text AS ledger_operations_retained,
         COALESCE((SELECT sum(amount_usdg_atomic) FROM abc_private.creator_fee_receipts WHERE finalized = true), 0)::text AS accrued_fee_total,
         COALESCE((SELECT sum(amount_usdg_atomic) FROM abc_private.creator_fee_claim_receipts WHERE finalized = true), 0)::text AS claimed_fee_total,
         COALESCE((SELECT sum(amount_usdg_atomic) FROM abc_private.referral_withdrawals WHERE status = 'RESERVED_FOR_MANUAL_PAYOUT'), 0)::text AS operations_payouts_reserved,
         COALESCE((SELECT sum(amount_usdg_atomic) FROM abc_private.referral_withdrawals WHERE status = 'PAID'), 0)::text AS operations_payouts_paid,
         COALESCE((SELECT sum(amount_usdg_atomic) FROM abc_private.quote_reservations WHERE status = 'ACTIVE'), 0)::text AS active_reservation_total,
         COALESCE((SELECT sum(amount_usdg_atomic) FROM abc_private.quote_reservations WHERE status = 'CONSUMED'), 0)::text AS consumed_reservation_total,
         (SELECT count(*) FROM abc_private.quote_reservations qr
           JOIN abc_private.quotes q ON q.id = qr.quote_id
          WHERE qr.status = 'ACTIVE' AND q.status = 'ISSUED'
            AND q.expires_at <= clock_timestamp() - interval '10 minutes')::text AS expired_active_reservations,
         (SELECT count(*) FROM abc_private.quotes q
           LEFT JOIN abc_private.quote_reservations qr ON qr.quote_id = q.id
          WHERE qr.id IS NULL
             OR (q.status IN ('ISSUED', 'ACCEPTED') AND qr.status <> 'ACTIVE')
             OR (q.status IN ('EXPIRED', 'CANCELLED') AND qr.status = 'ACTIVE')
             OR (q.status = 'SETTLED' AND qr.status <> 'CONSUMED'))::text AS quote_reservation_state_mismatches,
         ((SELECT count(*) FROM abc_private.settlement_intents si
             LEFT JOIN abc_private.quotes q ON q.id = si.quote_id
             WHERE q.id IS NULL
                OR (si.status = 'SETTLED' AND NOT EXISTS
                    (SELECT 1 FROM abc_private.settlements s WHERE s.settlement_intent_id = si.id))
                OR (si.status = 'AWAITING_TREASURY_PAYOUT' AND q.status <> 'ACCEPTED'))
          + (SELECT count(*) FROM abc_private.settlements s
               LEFT JOIN abc_private.settlement_intents si ON si.id = s.settlement_intent_id
              WHERE si.id IS NULL))::text AS settlement_record_mismatches,
         ((SELECT count(*) FROM abc_private.referral_rewards rr
             WHERE NOT EXISTS (SELECT 1 FROM abc_private.referral_ledger rl
                                WHERE rl.reward_id = rr.id AND rl.event_type = 'REWARD_ACCRUAL'))
          + (SELECT count(*) FROM abc_private.referral_ledger rl
               WHERE rl.event_type = 'REWARD_ACCRUAL'
                 AND NOT EXISTS (SELECT 1 FROM abc_private.referral_rewards rr WHERE rr.id = rl.reward_id)))::text
           AS referral_reward_ledger_mismatches,
         ((SELECT count(*) FROM abc_private.referral_withdrawals w
             WHERE w.status IN ('RESERVED_FOR_MANUAL_PAYOUT', 'PAID')
               AND NOT EXISTS (SELECT 1 FROM abc_private.treasury_ledger tl
                                WHERE tl.idempotency_key = 'referral-operations-reserve:' || w.id::text
                                  AND tl.account = 'OPERATIONS_RETAINED'
                                  AND tl.event_type = 'RESERVE_ALLOCATION'
                                  AND tl.delta_usdg_atomic = -w.amount_usdg_atomic))
          + (SELECT count(*) FROM abc_private.treasury_ledger tl
               WHERE tl.idempotency_key LIKE 'referral-operations-reserve:%'
                 AND NOT EXISTS (SELECT 1 FROM abc_private.referral_withdrawals w
                                  WHERE tl.idempotency_key = 'referral-operations-reserve:' || w.id::text))
          + (SELECT count(*) FROM abc_private.referral_withdrawals w
               WHERE w.status IN ('RESERVED_FOR_MANUAL_PAYOUT', 'PAID')
                 AND NOT EXISTS (SELECT 1 FROM abc_private.referral_ledger rl
                                  WHERE rl.withdrawal_id = w.id
                                    AND rl.event_type = 'WITHDRAWAL_RESERVATION'
                                    AND rl.delta_usdg_atomic = -w.amount_usdg_atomic
                                    AND rl.idempotency_key = 'referral-withdrawal-reserve:' || w.id::text))
          + (SELECT count(*) FROM abc_private.referral_ledger rl
               WHERE rl.event_type = 'WITHDRAWAL_RESERVATION'
                 AND NOT EXISTS (SELECT 1 FROM abc_private.referral_withdrawals w
                                  WHERE w.id = rl.withdrawal_id)))::text
           AS referral_withdrawal_ledger_mismatches
       FROM abc_private.treasury_state t
       WHERE t.singleton = true`,
    );
    const row = result.rows[0];
    if (!row) throw new Error("ABC treasury state is not initialized");

    const amount = (value: string): bigint => BigInt(value);
    const count = (value: string): number => Number(value);
    const creatorFeesReceivedUsdG = amount(row.creator_fees_received_usdg);
    const creatorFeeAccruedUsdG = amount(row.accrued_fee_total);
    const creatorFeeClaimedUsdG = amount(row.claimed_fee_total);
    const unclaimedCreatorFeesUsdG = creatorFeeAccruedUsdG - creatorFeeClaimedUsdG;
    const buybackAllocationOnAccruedCreatorFeesUsdG =
      creatorFeeAccruedUsdG * ARBITRAGE_ALLOCATION_BPS / 10_000n;
    const buybackAllocationOnClaimedCreatorFeesUsdG =
      creatorFeeClaimedUsdG * ARBITRAGE_ALLOCATION_BPS / 10_000n;
    const unclaimedBuybackAllocationUsdG =
      buybackAllocationOnAccruedCreatorFeesUsdG - buybackAllocationOnClaimedCreatorFeesUsdG;
    const operationsAllocationOnAccruedCreatorFeesUsdG =
      creatorFeeAccruedUsdG - buybackAllocationOnAccruedCreatorFeesUsdG;
    const buybackAvailableUsdG = amount(row.buyback_available_usdg);
    const buybackCommittedUsdG = amount(row.buyback_committed_usdg);
    const buybackSpentUsdG = amount(row.buyback_spent_usdg);
    const operationsRetainedUsdG = amount(row.operations_retained_usdg);
    const accruedBuybackCommittedUsdG = amount(row.buyback_accrued_committed_usdg);
    const accruedBuybackSpentUsdG = amount(row.buyback_accrued_spent_usdg);
    const activeCycleReservationTotalUsdG = amount(row.active_cycle_reservation_total);
    const operationsPayoutsReservedUsdG = amount(row.operations_payouts_reserved);
    const operationsPayoutsPaidUsdG = amount(row.operations_payouts_paid);
    const ledger = {
      creatorFeesReceivedUsdG: amount(row.ledger_creator_fees),
      buybackAvailableUsdG: amount(row.ledger_buyback_available),
      buybackCommittedUsdG: amount(row.ledger_buyback_committed),
      buybackSpentUsdG: amount(row.ledger_buyback_spent),
      operationsRetainedUsdG: amount(row.ledger_operations_retained),
    };
    const activeReservationTotalUsdG = amount(row.active_reservation_total);
    const consumedReservationTotalUsdG = amount(row.consumed_reservation_total);
    const expiredActiveReservations = count(row.expired_active_reservations);
    const quoteReservationStateMismatches = count(row.quote_reservation_state_mismatches);
    const settlementRecordMismatches = count(row.settlement_record_mismatches);
    const referralRewardLedgerMismatches = count(row.referral_reward_ledger_mismatches);
    const referralWithdrawalLedgerMismatches = count(row.referral_withdrawal_ledger_mismatches);
    const checks: TreasuryReconciliation["checks"] = {
      creatorFeesMatchLedger: creatorFeesReceivedUsdG === ledger.creatorFeesReceivedUsdG,
      creatorFeesMatchClaimReceipts: creatorFeesReceivedUsdG === creatorFeeClaimedUsdG,
      accruedFeesCoverClaims: unclaimedCreatorFeesUsdG >= 0n,
      inflowsMatchTreasuryBuckets: creatorFeesReceivedUsdG ===
        buybackAvailableUsdG + buybackCommittedUsdG + buybackSpentUsdG + operationsRetainedUsdG
        + operationsPayoutsReservedUsdG + operationsPayoutsPaidUsdG,
      availableMatchesLedger: buybackAvailableUsdG === ledger.buybackAvailableUsdG,
      committedMatchesLedger: buybackCommittedUsdG === ledger.buybackCommittedUsdG,
      committedMatchesActiveReservations: buybackCommittedUsdG === activeReservationTotalUsdG,
      spentMatchesLedger: buybackSpentUsdG === ledger.buybackSpentUsdG,
      operationsRetainedMatchesLedger: operationsRetainedUsdG === ledger.operationsRetainedUsdG,
      spentMatchesConsumedReservations: buybackSpentUsdG === consumedReservationTotalUsdG,
      noExpiredActiveReservations: expiredActiveReservations === 0,
      quoteReservationStatesMatch: quoteReservationStateMismatches === 0,
      settlementRecordsMatch: settlementRecordMismatches === 0,
      referralRewardsMatchLedger: referralRewardLedgerMismatches === 0,
      referralWithdrawalsMatchOperationsLedger: referralWithdrawalLedgerMismatches === 0,
      buybackAllocationMatchesClaimedCreatorFees: buybackAllocationOnClaimedCreatorFeesUsdG ===
        buybackAvailableUsdG + buybackCommittedUsdG + buybackSpentUsdG,
      operationsAllocationMatchesClaimedCreatorFees:
        creatorFeeClaimedUsdG - buybackAllocationOnClaimedCreatorFeesUsdG ===
        operationsRetainedUsdG + operationsPayoutsReservedUsdG + operationsPayoutsPaidUsdG,
      accruedBuybackBudgetCoversCommitments:
        buybackAllocationOnAccruedCreatorFeesUsdG >= accruedBuybackCommittedUsdG + accruedBuybackSpentUsdG,
      accruedBuybackCommitmentsMatchActiveCycles:
        accruedBuybackCommittedUsdG === activeCycleReservationTotalUsdG,
      accruedBuybackCommittedMatchesLedger:
        accruedBuybackCommittedUsdG === amount(row.ledger_accrued_committed),
      accruedBuybackSpentMatchesLedger:
        accruedBuybackSpentUsdG === amount(row.ledger_accrued_spent),
      ...(onchainTreasuryUsdGBalance === undefined ? {} : {
        onchainBalanceCoversAccountedTreasury: onchainTreasuryUsdGBalance >=
          buybackAvailableUsdG + buybackCommittedUsdG + operationsRetainedUsdG + operationsPayoutsReservedUsdG,
      }),
    };
    return {
      creatorFeesReceivedUsdG, creatorFeeAccruedUsdG, creatorFeeClaimedUsdG, unclaimedCreatorFeesUsdG,
      buybackAllocationOnAccruedCreatorFeesUsdG, buybackAllocationOnClaimedCreatorFeesUsdG,
      unclaimedBuybackAllocationUsdG, operationsAllocationOnAccruedCreatorFeesUsdG,
      buybackAvailableUsdG, buybackCommittedUsdG, buybackSpentUsdG, operationsRetainedUsdG,
      accruedBuybackCommittedUsdG, accruedBuybackSpentUsdG, activeCycleReservationTotalUsdG,
      operationsPayoutsReservedUsdG, operationsPayoutsPaidUsdG,
      ...(onchainTreasuryUsdGBalance === undefined ? {} : { onchainTreasuryUsdGBalance }),
      ledger, activeReservationTotalUsdG, consumedReservationTotalUsdG,
      expiredActiveReservations, quoteReservationStateMismatches,
      settlementRecordMismatches, referralRewardLedgerMismatches, referralWithdrawalLedgerMismatches,
      checks, reconciled: Object.values(checks).every(Boolean),
    };
  } finally {
    client.release();
  }
}
