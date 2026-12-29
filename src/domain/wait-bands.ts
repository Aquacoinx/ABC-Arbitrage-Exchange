export const WAIT_BANDS = [
  { id: "1_6_HOURS", label: "1–6 hours", minimumWaitMs: 1 * 60 * 60 * 1_000, maximumWaitMs: 6 * 60 * 60 * 1_000 },
  { id: "6_12_HOURS", label: "6–12 hours", minimumWaitMs: 6 * 60 * 60 * 1_000, maximumWaitMs: 12 * 60 * 60 * 1_000 },
  { id: "12_18_HOURS", label: "12–18 hours", minimumWaitMs: 12 * 60 * 60 * 1_000, maximumWaitMs: 18 * 60 * 60 * 1_000 },
  { id: "18_24_HOURS", label: "18–24 hours", minimumWaitMs: 18 * 60 * 60 * 1_000, maximumWaitMs: 24 * 60 * 60 * 1_000 },
] as const;

export type WaitBandId = typeof WAIT_BANDS[number]["id"];

export interface ResolvedWaitBand {
  id: WaitBandId;
  label: string;
  minimumWaitMs: number;
  maximumWaitMs: number;
  estimatedWaitMs: number;
}

/**
 * Resolve the participant's selected payout window against live queue demand.
 * Queue estimates outside the chosen band are rejected rather than silently
 * moving the participant into a different rate band.
 */
export function resolveWaitBand(
  id: WaitBandId,
  estimatedQueueDelayMs: number,
): ResolvedWaitBand {
  const band = WAIT_BANDS.find((candidate) => candidate.id === id);
  if (!band) throw new Error("UNKNOWN_SETTLEMENT_WAIT_BAND");
  if (!Number.isSafeInteger(estimatedQueueDelayMs) || estimatedQueueDelayMs < 0) {
    throw new Error("INVALID_QUEUE_DELAY_ESTIMATE");
  }
  const estimatedWaitMs = Math.max(band.minimumWaitMs, estimatedQueueDelayMs);
  if (estimatedWaitMs > band.maximumWaitMs) {
    throw new Error("QUEUE_DELAY_EXCEEDS_SELECTED_WAIT_BAND");
  }
  return { ...band, estimatedWaitMs };
}
