import type { Opportunity } from "./profitability.js";
import { evaluateOpportunity } from "./profitability.js";
import type { Treasury } from "./treasury.js";
import { availableBuybackUsdG, reserveBuyback } from "./treasury.js";
export interface QuoteRequest {
  id: string; wallet: string; purchaseCostUsdG: bigint; buybackProceedsUsdG: bigint;
  executionCostsUsdG: bigint; abcQuantityAtomic: bigint; now: number; ttlMs: number;
}
export interface ExecutableQuote {
  id: string; wallet: string; purchaseCostUsdG: bigint; buybackProceedsUsdG: bigint;
  abcQuantityAtomic: bigint; expiresAt: number; reservedUsdG: bigint;
  grossReturnUsdG: bigint; totalCostsUsdG: bigint; netReturnUsdG: bigint; netReturnBps: bigint;
}
export function issueQuote(t: Treasury, r: QuoteRequest, policy: { minimumNetReturnBps: bigint; maximumNetReturnBps: bigint; maximumQuoteTtlMs: number }): { treasury: Treasury; quote: ExecutableQuote } {
  if (!r.id || !r.wallet || r.ttlMs <= 0 || r.ttlMs > policy.maximumQuoteTtlMs) throw new Error("Invalid quote identity or expiry");
  if (r.now < 0 || r.abcQuantityAtomic <= 0n || r.buybackProceedsUsdG <= 0n) throw new Error("Invalid quote amounts");
  if (r.buybackProceedsUsdG > availableBuybackUsdG(t)) throw new Error("Insufficient uncommitted USDG treasury reserve");
  const opportunity: Opportunity = { purchaseCostUsdG:r.purchaseCostUsdG, buybackProceedsUsdG:r.buybackProceedsUsdG, executionCostsUsdG:r.executionCostsUsdG, quoteExpiresAt:r.now+r.ttlMs };
  const result=evaluateOpportunity(opportunity,r.now,policy.minimumNetReturnBps,policy.maximumNetReturnBps);
  if (!result.eligible) throw new Error(result.reason);
  const next=reserveBuyback(t,r.buybackProceedsUsdG);
  return { treasury:next, quote:{ id:r.id,wallet:r.wallet,purchaseCostUsdG:r.purchaseCostUsdG,buybackProceedsUsdG:r.buybackProceedsUsdG,
    abcQuantityAtomic:r.abcQuantityAtomic,expiresAt:r.now+r.ttlMs,reservedUsdG:r.buybackProceedsUsdG,
    grossReturnUsdG:result.grossReturnUsdG,totalCostsUsdG:result.totalCostsUsdG,netReturnUsdG:result.netReturnUsdG,netReturnBps:result.netReturnBps } };
}
