export type QueueStatus = "QUEUED" | "WAITING" | "ANALYSIS" | "QUOTED" | "CANCELLED" | "EXPIRED" | "COMPLETED";
export interface QueueEntry { id: string; wallet: string; enqueuedAt: number; status: QueueStatus; waitingPeriodMs: number; startedAt?: number; completedAt?: number; }
export const MIN_TRADE_WAITING_PERIOD_MS = 60 * 60 * 1000;
export const MAX_TRADE_WAITING_PERIOD_MS = 24 * 60 * 60 * 1000;
export function isValidTradeWaitingPeriod(ms: number): boolean {
  return Number.isSafeInteger(ms) && ms >= MIN_TRADE_WAITING_PERIOD_MS && ms <= MAX_TRADE_WAITING_PERIOD_MS;
}
export interface QueueStats { activeCount: number; completedCount: number; cancelledCount: number; averageWaitMs: number; estimatedWaitMs: number; throughputPerHour: number; }
export function queuePosition(entries: readonly QueueEntry[], id: string): number | null {
  const active = entries.filter(e => e.status === "QUEUED" || e.status === "WAITING").sort((a,b) => a.enqueuedAt-b.enqueuedAt || a.id.localeCompare(b.id));
  const index = active.findIndex(e => e.id === id);
  return index < 0 ? null : index + 1;
}
export function estimatedWaitMs(position: number, throughputPerHour: number): number {
  if (position < 1 || throughputPerHour <= 0) return 0;
  return Math.ceil(position * 3_600_000 / throughputPerHour);
}
export function canStartAnalysis(entry: QueueEntry, now: number): boolean {
  return entry.status === "WAITING" && entry.startedAt !== undefined && isValidTradeWaitingPeriod(entry.waitingPeriodMs) && now >= entry.startedAt + entry.waitingPeriodMs;
}
export function summarizeQueue(entries: readonly QueueEntry[], throughputPerHour: number): QueueStats {
  const active = entries.filter(e => e.status === "QUEUED" || e.status === "WAITING");
  const completed = entries.filter(e => e.status === "COMPLETED");
  const cancelled = entries.filter(e => e.status === "CANCELLED");
  const waits = completed.filter(e => e.startedAt !== undefined && e.completedAt !== undefined).map(e => e.completedAt! - e.startedAt!);
  return { activeCount: active.length, completedCount: completed.length, cancelledCount: cancelled.length,
    averageWaitMs: waits.length ? Math.floor(waits.reduce((a,b)=>a+b,0)/waits.length) : 0,
    estimatedWaitMs: estimatedWaitMs(active.length, throughputPerHour), throughputPerHour };
}
