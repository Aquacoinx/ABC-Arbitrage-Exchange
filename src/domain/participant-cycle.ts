export const USDG_ATOMIC_PER_USD = 1_000_000n;
export const MAX_CYCLE_PURCHASE_USDG_ATOMIC = 100n * USDG_ATOMIC_PER_USD;
export const MAX_CYCLE_PAYOUT_USDG_ATOMIC = 105n * USDG_ATOMIC_PER_USD;
export const MIN_ABC_HOLD_MS = 60 * 60 * 1_000;
export const MIN_SETTLEMENT_WAIT_MS = 60 * 60 * 1_000;
export const MAX_SETTLEMENT_WAIT_MS = 24 * 60 * 60 * 1_000;
export const MIN_CYCLE_RETURN_BPS = 200n;
export const MAX_CYCLE_RETURN_BPS = 500n;

export type CycleExit = "COMPLETION" | "CANCELLATION";

export interface CyclePayout {
  principalUsdGAtomic: bigint;
  additionalUsdGAtomic: bigint;
  totalUsdGAtomic: bigint;
  exit: CycleExit;
}

/** Validate a single participant's market purchase, not their aggregate daily volume. */
export function validateCyclePurchaseAmount(amountUsdGAtomic: bigint): void {
  if (amountUsdGAtomic <= 0n || amountUsdGAtomic > MAX_CYCLE_PURCHASE_USDG_ATOMIC) {
    throw new Error("CYCLE_PURCHASE_MUST_BE_WITHIN_0_AND_100_USDG");
  }
}

/** The participant must retain the purchased ABC for at least one full hour. */
export function getCycleHoldEligibility(purchasedAtMs: number, nowMs: number): {
  eligible: boolean;
  eligibleAtMs: number;
  remainingMs: number;
} {
  if (!Number.isSafeInteger(purchasedAtMs) || purchasedAtMs < 0 ||
      !Number.isSafeInteger(nowMs) || nowMs < 0) {
    throw new Error("INVALID_CYCLE_HOLD_TIMESTAMP");
  }
  const eligibleAtMs = purchasedAtMs + MIN_ABC_HOLD_MS;
  if (!Number.isSafeInteger(eligibleAtMs)) throw new Error("CYCLE_HOLD_TIMESTAMP_OUT_OF_RANGE");
  return {
    eligible: nowMs >= eligibleAtMs,
    eligibleAtMs,
    remainingMs: Math.max(0, eligibleAtMs - nowMs),
  };
}

/** The 1–24 hour estimate begins after ABC has been returned to the project. */
export function validateSettlementWaitMs(waitMs: number): void {
  if (!Number.isSafeInteger(waitMs) ||
      waitMs < MIN_SETTLEMENT_WAIT_MS ||
      waitMs > MAX_SETTLEMENT_WAIT_MS) {
    throw new Error("SETTLEMENT_WAIT_MUST_BE_BETWEEN_1_AND_24_HOURS");
  }
}

/**
 * Calculate the only two permitted exits. Cancellation is principal-only;
 * it never inherits or pays the quoted completion premium.
 */
export function calculateCyclePayout(input: {
  principalUsdGAtomic: bigint;
  acceptedReturnBps: bigint;
  exit: CycleExit;
}): CyclePayout {
  const { principalUsdGAtomic, acceptedReturnBps, exit } = input;
  if (principalUsdGAtomic <= 0n) throw new Error("CYCLE_PRINCIPAL_MUST_BE_POSITIVE");
  if (acceptedReturnBps < MIN_CYCLE_RETURN_BPS || acceptedReturnBps > MAX_CYCLE_RETURN_BPS) {
    throw new Error("CYCLE_RETURN_MUST_BE_BETWEEN_2_AND_5_PERCENT");
  }
  if (exit !== "COMPLETION" && exit !== "CANCELLATION") {
    throw new Error("INVALID_CYCLE_EXIT");
  }
  const additionalUsdGAtomic = exit === "COMPLETION"
    ? (principalUsdGAtomic * acceptedReturnBps + 9_999n) / 10_000n
    : 0n;
  return {
    principalUsdGAtomic,
    additionalUsdGAtomic,
    totalUsdGAtomic: principalUsdGAtomic + additionalUsdGAtomic,
    exit,
  };
}
