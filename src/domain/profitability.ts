export interface Opportunity {
  purchaseUsdG: bigint;
  abcQuantityAtomic: bigint;
  buybackProceedsUsdG: bigint;
  creatorFeeUsdG: bigint;
  marketSlippageUsdG: bigint;
  networkCostUsdG: bigint;
  otherCostUsdG: bigint;
  quoteExpiresAt: number;
}
export interface ProfitabilityResult {
  eligible: boolean;
  reason: string;
  grossReturnUsdG: bigint;
  totalCostsUsdG: bigint;
  netReturnUsdG: bigint;
  netReturnBps: bigint;
}
export function evaluateOpportunity(
  opportunity: Opportunity, now: number, minimumNetReturnBps: bigint, maximumNetReturnBps: bigint,
): ProfitabilityResult {
  const zero = { grossReturnUsdG: 0n, totalCostsUsdG: 0n, netReturnUsdG: 0n, netReturnBps: 0n };
  if (opportunity.quoteExpiresAt <= now) return { eligible: false, reason: "Quote expired", ...zero };
  if (opportunity.purchaseUsdG <= 0n || opportunity.abcQuantityAtomic <= 0n || opportunity.buybackProceedsUsdG <= 0n) return { eligible: false, reason: "Amounts must be positive", ...zero };
  const costs = opportunity.creatorFeeUsdG + opportunity.marketSlippageUsdG + opportunity.networkCostUsdG + opportunity.otherCostUsdG;
  if ([opportunity.creatorFeeUsdG, opportunity.marketSlippageUsdG, opportunity.networkCostUsdG, opportunity.otherCostUsdG].some(v => v < 0n)) return { eligible: false, reason: "Costs cannot be negative", ...zero };
  const gross = opportunity.buybackProceedsUsdG - opportunity.purchaseUsdG;
  const net = gross - costs;
  const bps = net * 10_000n / opportunity.purchaseUsdG;
  const result = { grossReturnUsdG: gross, totalCostsUsdG: costs, netReturnUsdG: net, netReturnBps: bps };
  if (bps < minimumNetReturnBps) return { eligible: false, reason: "Net return below policy", ...result };
  if (bps > maximumNetReturnBps) return { eligible: false, reason: "Net return exceeds configured review band", ...result };
  return { eligible: true, reason: "Eligible under configured policy", ...result };
}
