import { resolveWaitBand, type WaitBandId } from "./wait-bands.js";

export const MIN_DYNAMIC_WAIT_MS = 60 * 60 * 1_000;
export const MAX_DYNAMIC_WAIT_MS = 24 * 60 * 60 * 1_000;
export const MIN_DYNAMIC_RETURN_BPS = 200n;
export const MAX_DYNAMIC_RETURN_BPS = 500n;
const BPS = 10_000n;

export interface DynamicQuoteInput {
  principalUsdGAtomic: bigint;
  executionCostsUsdGAtomic: bigint;
  availableBuybackReserveUsdGAtomic: bigint;
  selectedWaitMs: number;
  selectedWaitBand?: WaitBandId;
  queuedAheadCount: number;
  completedCyclesPerHour: number;
}

export interface DynamicQuoteTerms {
  available: boolean;
  reason: "AVAILABLE" | "INSUFFICIENT_TREASURY_RESERVE" | "QUEUE_ESTIMATE_UNAVAILABLE" | "WAIT_EXCEEDS_24_HOURS" | "QUEUE_DELAY_EXCEEDS_SELECTED_WAIT_BAND";
  selectedWaitMs: number;
  estimatedQueueDelayMs: number | null;
  estimatedSettlementWaitMs: number | null;
  returnBps: bigint | null;
  additionalReturnUsdGAtomic: bigint | null;
  executionCostsUsdGAtomic: bigint;
  totalPayoutUsdGAtomic: bigint | null;
  requiredBuybackReserveUsdGAtomic: bigint | null;
  treasuryCapacityCycles: bigint;
  queuedAheadCount: number;
}

/** Linear, transparent schedule: 1h = 2%, 24h = 5%, rounded to integer BPS. */
export function returnBpsForWait(waitMs: number): bigint {
  if (!Number.isSafeInteger(waitMs) || waitMs < MIN_DYNAMIC_WAIT_MS || waitMs > MAX_DYNAMIC_WAIT_MS) {
    throw new Error("WAIT_MUST_BE_BETWEEN_1_AND_24_HOURS");
  }
  const elapsed = BigInt(waitMs - MIN_DYNAMIC_WAIT_MS);
  const range = BigInt(MAX_DYNAMIC_WAIT_MS - MIN_DYNAMIC_WAIT_MS);
  return MIN_DYNAMIC_RETURN_BPS +
    (elapsed * (MAX_DYNAMIC_RETURN_BPS - MIN_DYNAMIC_RETURN_BPS) + range / 2n) / range;
}

/** Uses queue demand and only verified uncommitted Treasury reserve. */
export function calculateDynamicQuoteTerms(input: DynamicQuoteInput): DynamicQuoteTerms {
  const {
    principalUsdGAtomic, executionCostsUsdGAtomic, availableBuybackReserveUsdGAtomic,
    selectedWaitMs, selectedWaitBand, queuedAheadCount, completedCyclesPerHour,
  } = input;
  if (principalUsdGAtomic <= 0n || executionCostsUsdGAtomic < 0n ||
      availableBuybackReserveUsdGAtomic < 0n) throw new Error("INVALID_DYNAMIC_QUOTE_AMOUNTS");
  if (!Number.isSafeInteger(selectedWaitMs) || selectedWaitMs < MIN_DYNAMIC_WAIT_MS ||
      selectedWaitMs > MAX_DYNAMIC_WAIT_MS) throw new Error("WAIT_MUST_BE_BETWEEN_1_AND_24_HOURS");
  if (!Number.isSafeInteger(queuedAheadCount) || queuedAheadCount < 0) throw new Error("INVALID_QUEUE_DEMAND");
  if (!Number.isFinite(completedCyclesPerHour) || completedCyclesPerHour < 0) throw new Error("INVALID_QUEUE_THROUGHPUT");

  const estimatedQueueDelayMs = queuedAheadCount === 0
    ? 0
    : completedCyclesPerHour > 0
      ? Math.ceil(queuedAheadCount / completedCyclesPerHour * 60 * 60 * 1_000)
      : null;

  let estimatedSettlementWaitMs = estimatedQueueDelayMs === null
    ? null
    : Math.max(selectedWaitMs, estimatedQueueDelayMs);
  let bandExceeded = false;
  if (selectedWaitBand && estimatedQueueDelayMs !== null) {
    try {
      estimatedSettlementWaitMs = resolveWaitBand(selectedWaitBand, estimatedQueueDelayMs).estimatedWaitMs;
    } catch (error) {
      if (error instanceof Error && error.message === "QUEUE_DELAY_EXCEEDS_SELECTED_WAIT_BAND") bandExceeded = true;
      else throw error;
    }
  }

  if (bandExceeded) {
    return {
      available: false, reason: "QUEUE_DELAY_EXCEEDS_SELECTED_WAIT_BAND", selectedWaitMs,
      estimatedQueueDelayMs, estimatedSettlementWaitMs: null, returnBps: null,
      additionalReturnUsdGAtomic: null, executionCostsUsdGAtomic,
      totalPayoutUsdGAtomic: null, requiredBuybackReserveUsdGAtomic: null,
      treasuryCapacityCycles: 0n, queuedAheadCount,
    };
  }
  if (estimatedSettlementWaitMs === null) {
    return {
      available: false, reason: "QUEUE_ESTIMATE_UNAVAILABLE", selectedWaitMs,
      estimatedQueueDelayMs, estimatedSettlementWaitMs, returnBps: null,
      additionalReturnUsdGAtomic: null, executionCostsUsdGAtomic,
      totalPayoutUsdGAtomic: null, requiredBuybackReserveUsdGAtomic: null,
      treasuryCapacityCycles: 0n, queuedAheadCount,
    };
  }
  if (estimatedSettlementWaitMs > MAX_DYNAMIC_WAIT_MS) {
    return {
      available: false, reason: "WAIT_EXCEEDS_24_HOURS", selectedWaitMs,
      estimatedQueueDelayMs, estimatedSettlementWaitMs, returnBps: null,
      additionalReturnUsdGAtomic: null, executionCostsUsdGAtomic,
      totalPayoutUsdGAtomic: null, requiredBuybackReserveUsdGAtomic: null,
      treasuryCapacityCycles: 0n, queuedAheadCount,
    };
  }

  const returnBps = returnBpsForWait(estimatedSettlementWaitMs);
  const additionalReturnUsdGAtomic = (principalUsdGAtomic * returnBps + BPS - 1n) / BPS;
  const totalPayoutUsdGAtomic = principalUsdGAtomic + additionalReturnUsdGAtomic;
  const requiredBuybackReserveUsdGAtomic = totalPayoutUsdGAtomic + executionCostsUsdGAtomic;
  const treasuryCapacityCycles = requiredBuybackReserveUsdGAtomic > 0n
    ? availableBuybackReserveUsdGAtomic / requiredBuybackReserveUsdGAtomic
    : 0n;
  const available = treasuryCapacityCycles >= 1n;

  return {
    available,
    reason: available ? "AVAILABLE" : "INSUFFICIENT_TREASURY_RESERVE",
    selectedWaitMs, estimatedQueueDelayMs, estimatedSettlementWaitMs,
    returnBps, additionalReturnUsdGAtomic, executionCostsUsdGAtomic,
    totalPayoutUsdGAtomic, requiredBuybackReserveUsdGAtomic,
    treasuryCapacityCycles, queuedAheadCount,
  };
}
