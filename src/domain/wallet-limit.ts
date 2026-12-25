export const WALLET_LIMIT_WINDOW_MS = 24 * 60 * 60 * 1000;

export type WalletUsageStatus = "RESERVED" | "COMPLETED" | "RELEASED";
export interface WalletTradeUsage {
  id: string;
  wallet: string;
  acceptedAt: number;
  amountUsdG: bigint;
  status: WalletUsageStatus;
}
export interface WalletLimitPolicy {
  /** Maximum USDG atomic units per wallet in a rolling 24-hour window. Configure from verified token metadata; no decimal assumption is made. */
  maxRolling24hUsdGAtomic: bigint;
}
export type WalletLimitDecision =
  | { accepted: true; usage: WalletTradeUsage[]; usedUsdGAtomic: bigint; remainingUsdGAtomic: bigint }
  | { accepted: false; reason: string; usedUsdGAtomic: bigint; remainingUsdGAtomic: bigint };

function validatePolicy(policy: WalletLimitPolicy): void {
  if (typeof policy.maxRolling24hUsdGAtomic !== "bigint" || policy.maxRolling24hUsdGAtomic <= 0n) {
    throw new Error("Rolling wallet limit must be a positive USDG atomic-unit bigint");
  }
}
function validateUsage(entry: WalletTradeUsage): void {
  if (!entry.id || !entry.wallet || !Number.isSafeInteger(entry.acceptedAt) || entry.acceptedAt < 0 ||
      typeof entry.amountUsdG !== "bigint" || entry.amountUsdG <= 0n ||
      !["RESERVED", "COMPLETED", "RELEASED"].includes(entry.status)) {
    throw new Error("Invalid wallet usage record");
  }
}

/** Reserves a trade's USDG purchase amount against this wallet's rolling 24-hour allowance. */
export function reserveWalletRollingLimit(
  history: readonly WalletTradeUsage[],
  candidate: Omit<WalletTradeUsage, "status">,
  policy: WalletLimitPolicy,
  now: number,
): WalletLimitDecision {
  validatePolicy(policy);
  validateUsage({ ...candidate, status: "RESERVED" });
  if (!Number.isSafeInteger(now) || now < candidate.acceptedAt || now < 0) throw new Error("Invalid wallet limit evaluation time");
  for (const entry of history) validateUsage(entry);
  if (history.some(entry => entry.id === candidate.id)) throw new Error("Duplicate wallet usage identity");

  const wallet = candidate.wallet.toLowerCase();
  const cutoff = now - WALLET_LIMIT_WINDOW_MS;
  const used = history
    .filter(entry => entry.wallet.toLowerCase() === wallet && entry.status !== "RELEASED" &&
      entry.acceptedAt > cutoff && entry.acceptedAt <= now)
    .reduce((total, entry) => total + entry.amountUsdG, 0n);
  const remaining = used >= policy.maxRolling24hUsdGAtomic ? 0n : policy.maxRolling24hUsdGAtomic - used;
  if (candidate.amountUsdG > remaining) {
    return { accepted: false, reason: "Rolling 24-hour USDG wallet limit exceeded", usedUsdGAtomic: used, remainingUsdGAtomic: remaining };
  }
  const record: WalletTradeUsage = { ...candidate, status: "RESERVED" };
  return {
    accepted: true,
    usage: [...history, record],
    usedUsdGAtomic: used + candidate.amountUsdG,
    remainingUsdGAtomic: remaining - candidate.amountUsdG,
  };
}

/** Releases a reservation only when its trade is cancelled before execution. */
export function releaseWalletUsage(history: readonly WalletTradeUsage[], id: string): WalletTradeUsage[] {
  let found = false;
  const next = history.map(entry => {
    if (entry.id !== id) return entry;
    if (entry.status !== "RESERVED") throw new Error("Only a reserved wallet usage record can be released");
    found = true;
    return { ...entry, status: "RELEASED" as const };
  });
  if (!found) throw new Error("Wallet usage reservation not found");
  return next;
}
