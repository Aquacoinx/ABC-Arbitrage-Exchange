import type { Treasury } from "./treasury.js";
import { availableBuybackUsdG } from "./treasury.js";
import type { Opportunity } from "./profitability.js";
import { evaluateOpportunity } from "./profitability.js";

export interface RiskPolicy {
  maxSingleBuybackUsdG: bigint;
  minimumSafetyReserveUsdG: bigint;
  minimumNetReturnBps: bigint;
  maximumNetReturnBps: bigint;
}

export type RiskDecision = { accepted: true; netReturnBps: bigint } | { accepted: false; reason: string };

export function assessBuybackRisk(
  treasury: Treasury,
  opportunity: Opportunity,
  policy: RiskPolicy,
  now: number,
): RiskDecision {
  const safety = treasury.reserves.safety;
  if (safety < policy.minimumSafetyReserveUsdG) return { accepted: false, reason: "Safety reserve below required minimum" };
  if (opportunity.buybackProceedsUsdG > policy.maxSingleBuybackUsdG) return { accepted: false, reason: "Buyback exceeds per-trade cap" };
  if (opportunity.buybackProceedsUsdG > availableBuybackUsdG(treasury)) return { accepted: false, reason: "Insufficient uncommitted buyback reserve" };
  const result = evaluateOpportunity(opportunity, now, policy.minimumNetReturnBps, policy.maximumNetReturnBps);
  if (!result.eligible) return { accepted: false, reason: result.reason };
  return { accepted: true, netReturnBps: result.netReturnBps };
}
