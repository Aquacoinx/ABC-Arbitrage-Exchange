export interface Opportunity {
  purchaseCostUsdG: bigint;
  buybackProceedsUsdG: bigint;
  executionCostsUsdG: bigint;
  quoteExpiresAt: number;
}

export type OpportunityDecision =
  | { eligible: true; netReturnBps: bigint }
  | { eligible: false; reason: string; netReturnBps?: bigint };

export function evaluateOpportunity(
  opportunity: Opportunity,
  now: number,
  minReturnBps = 200n,
  maxReturnBps = 500n,
): OpportunityDecision {
  const { purchaseCostUsdG, buybackProceedsUsdG, executionCostsUsdG, quoteExpiresAt } = opportunity;
  if (purchaseCostUsdG <= 0n) return { eligible: false, reason: "Purchase cost must be positive" };
  if (buybackProceedsUsdG < 0n || executionCostsUsdG < 0n) {
    return { eligible: false, reason: "Proceeds and costs cannot be negative" };
  }
  if (quoteExpiresAt <= now) return { eligible: false, reason: "Quote expired" };
  const net = buybackProceedsUsdG - purchaseCostUsdG - executionCostsUsdG;
  const bps = (net * 10_000n) / purchaseCostUsdG;
  if (bps < minReturnBps) return { eligible: false, reason: "Net return below configured minimum", netReturnBps: bps };
  if (bps > maxReturnBps) return { eligible: false, reason: "Net return above configured programme band", netReturnBps: bps };
  return { eligible: true, netReturnBps: bps };
}
