import assert from "node:assert/strict";
import test from "node:test";
import type { SqlPool } from "./quote-issuer.js";
import { readTreasuryReconciliation } from "./treasury-audit.js";

function auditPool(overrides: Record<string, string> = {}): SqlPool {
  const row = {
    creator_fees_received_usdg: "10000000",
    buyback_available_usdg: "8000000",
    buyback_committed_usdg: "0",
    buyback_spent_usdg: "0",
    operations_retained_usdg: "2000000",
    buyback_accrued_committed_usdg: "0",
    buyback_accrued_spent_usdg: "0",
    active_cycle_reservation_total: "0",
    ledger_accrued_committed: "0",
    ledger_accrued_spent: "0",
    ledger_creator_fees: "10000000",
    ledger_buyback_available: "8000000",
    ledger_buyback_committed: "0",
    ledger_buyback_spent: "0",
    ledger_operations_retained: "2000000",
    accrued_fee_total: "10000000",
    claimed_fee_total: "10000000",
    operations_payouts_reserved: "0",
    operations_payouts_paid: "0",
    active_reservation_total: "0",
    consumed_reservation_total: "0",
    expired_active_reservations: "0",
    quote_reservation_state_mismatches: "0",
    settlement_record_mismatches: "0",
    referral_reward_ledger_mismatches: "0",
    referral_withdrawal_ledger_mismatches: "0",
    ...overrides,
  };
  return {
    connect: async () => ({
      query: async () => ({ rows: [row], rowCount: 1 }),
      release: () => {},
    }),
  } as unknown as SqlPool;
}

test("treasury audit fails closed when live central USDG is below recorded liquid reserves", async () => {
  const result = await readTreasuryReconciliation(auditPool(), 9_999_999n);
  assert.equal(result.onchainTreasuryUsdGBalance, 9_999_999n);
  assert.equal(result.checks.onchainBalanceCoversAccountedTreasury, false);
  assert.equal(result.reconciled, false);
});

test("treasury audit passes the live-balance check only when all liquid reserves are covered", async () => {
  const result = await readTreasuryReconciliation(auditPool(), 10_000_000n);
  assert.equal(result.checks.onchainBalanceCoversAccountedTreasury, true);
  assert.equal(result.reconciled, true);
});

test("offline unit audits retain their existing ledger-only checks", async () => {
  const result = await readTreasuryReconciliation(auditPool());
  assert.equal("onchainBalanceCoversAccountedTreasury" in result.checks, false);
  assert.equal(result.checks.buybackAllocationMatchesClaimedCreatorFees, true);
  assert.equal(result.checks.operationsAllocationMatchesClaimedCreatorFees, true);
  assert.equal(result.reconciled, true);
});

test("treasury audit calculates buyback allocation from total accrued creator fees while separating unclaimed amounts", async () => {
  const result = await readTreasuryReconciliation(auditPool({
    creator_fees_received_usdg: "26255820",
    buyback_available_usdg: "21004656",
    operations_retained_usdg: "5251164",
    ledger_creator_fees: "26255820",
    ledger_buyback_available: "21004656",
    ledger_operations_retained: "5251164",
    accrued_fee_total: "30606135",
    claimed_fee_total: "26255820",
  }));
  assert.equal(result.buybackAllocationOnAccruedCreatorFeesUsdG, 24_484_908n);
  assert.equal(result.buybackAllocationOnClaimedCreatorFeesUsdG, 21_004_656n);
  assert.equal(result.unclaimedBuybackAllocationUsdG, 3_480_252n);
  assert.equal(result.operationsAllocationOnAccruedCreatorFeesUsdG, 6_121_227n);
});
