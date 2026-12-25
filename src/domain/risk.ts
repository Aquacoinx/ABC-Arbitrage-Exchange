import type { Treasury } from "./treasury.js";
import { availableBuybackUsdG } from "./treasury.js";
import type { Opportunity } from "./profitability.js";
import { evaluateOpportunity } from "./profitability.js";
export interface RiskPolicy { maxSingleBuybackUsdG: bigint; minimumSafetyReserveUsdG: bigint; minimumNetReturnBps: bigint; maximumNetReturnBps: bigint; }
export type RiskDecision = { accepted: true; netReturnBps: bigint } | { accepted: false; reason: string };
export function assessBuybackRisk(t: Treasury, o: Opportunity, p: RiskPolicy, now: number): RiskDecision {
  if (t.reserves.safety < p.minimumSafetyReserveUsdG) return { accepted: false, reason: "Safety reserve below required minimum" };
  if (o.buybackProceedsUsdG > p.maxSingleBuybackUsdG) return { accepted: false, reason: "Buyback exceeds per-trade cap" };
  if (o.buybackProceedsUsdG > availableBuybackUsdG(t)) return { accepted: false, reason: "Insufficient uncommitted buyback reserve" };
  const result = evaluateOpportunity(o, now, p.minimumNetReturnBps, p.maximumNetReturnBps);
  if (!result.eligible) return { accepted: false, reason: result.reason };
  return { accepted: true, netReturnBps: result.netReturnBps };
}
