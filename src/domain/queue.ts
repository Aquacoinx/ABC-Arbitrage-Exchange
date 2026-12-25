export type TraderStatus = "registered" | "queued" | "analysing" | "quoted" | "eligible" | "rejected" | "settled";

const transitions: Record<TraderStatus, readonly TraderStatus[]> = {
  registered: ["queued"],
  queued: ["analysing"],
  analysing: ["quoted", "rejected", "queued"],
  quoted: ["eligible", "rejected", "queued"],
  eligible: ["settled", "rejected", "queued"],
  rejected: ["queued"],
  settled: ["queued"],
};

export function transitionTrader(current: TraderStatus, next: TraderStatus): TraderStatus {
  if (!transitions[current].includes(next)) {
    throw new Error(`Invalid trader transition: ${current} -> ${next}`);
  }
  return next;
}
