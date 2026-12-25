export interface Opportunity {
  purchaseCostUsdG: bigint;
  buybackProceedsUsdG: bigint;
  executionCostsUsdG: bigint;
  quoteExpiresAt: number;
  abcQuantityAtomic?: bigint;
  creatorFeeUsdG?: bigint;
  marketSlippageUsdG?: bigint;
  networkCostUsdG?: bigint;
  otherCostUsdG?: bigint;
}
export interface ProfitabilityResult {
  eligible: boolean; reason: string; grossReturnUsdG: bigint; totalCostsUsdG: bigint;
  netReturnUsdG: bigint; netReturnBps: bigint;
}
export function evaluateOpportunity(o: Opportunity, now: number, minBps: bigint, maxBps: bigint): ProfitabilityResult {
  const zero = { grossReturnUsdG: 0n, totalCostsUsdG: 0n, netReturnUsdG: 0n, netReturnBps: 0n };
  if (o.quoteExpiresAt <= now) return { eligible: false, reason: "Quote expired", ...zero };
  if (o.purchaseCostUsdG <= 0n || o.buybackProceedsUsdG <= 0n) return { eligible: false, reason: "Amounts must be positive", ...zero };
  const itemized = (o.creatorFeeUsdG ?? 0n) + (o.marketSlippageUsdG ?? 0n) + (o.networkCostUsdG ?? 0n) + (o.otherCostUsdG ?? 0n);
  const costs = o.executionCostsUsdG + itemized;
  if (costs < 0n || itemized < 0n) return { eligible: false, reason: "Costs cannot be negative", ...zero };
  const gross = o.buybackProceedsUsdG - o.purchaseCostUsdG;
  const net = gross - costs;
  const bps = net * 10_000n / o.purchaseCostUsdG;
  const result = { grossReturnUsdG: gross, totalCostsUsdG: costs, netReturnUsdG: net, netReturnBps: bps };
  if (bps < minBps) return { eligible: false, reason: "Net return below policy", ...result };
  if (bps > maxBps) return { eligible: false, reason: "Net return exceeds configured review band", ...result };
  return { eligible: true, reason: "Eligible under configured policy", ...result };
}
