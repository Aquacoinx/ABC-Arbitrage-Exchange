export interface MarketEvidence {
  tokenAddress: string | null;
  poolAddress: string | null;
  observedAt: number;
  quoteExpiresAt: number;
  inputUsdG: bigint;
  expectedOutputAtomic: bigint;
  minimumOutputAtomic: bigint;
  priceImpactBps: bigint;
  availableDepthUsdG: bigint;
  poolIdentityVerified: boolean;
  quoteSource: "PONS_FAMILY";
}

export interface MarketPolicy {
  maxAgeMs: number;
  maxPriceImpactBps: bigint;
  minimumDepthMultipleBps: bigint;
}

export type MarketDecision = { accepted: true } | { accepted: false; reason: string };

export function validateMarketEvidence(
  evidence: MarketEvidence,
  policy: MarketPolicy,
  now: number,
): MarketDecision {
  if (!evidence.tokenAddress || !evidence.poolAddress) return { accepted: false, reason: "ABC token and pool identities are not configured" };
  if (!evidence.poolIdentityVerified) return { accepted: false, reason: "Pool identity is not verified" };
  if (evidence.quoteSource !== "PONS_FAMILY") return { accepted: false, reason: "Unexpected market source" };
  if (evidence.inputUsdG <= 0n || evidence.expectedOutputAtomic <= 0n || evidence.minimumOutputAtomic <= 0n) {
    return { accepted: false, reason: "Quote amounts must be positive" };
  }
  if (evidence.minimumOutputAtomic > evidence.expectedOutputAtomic) return { accepted: false, reason: "Minimum output exceeds expected output" };
  if (evidence.observedAt > now || now - evidence.observedAt > policy.maxAgeMs) return { accepted: false, reason: "Market evidence is stale or future-dated" };
  if (evidence.quoteExpiresAt <= now) return { accepted: false, reason: "Quote expired" };
  if (evidence.priceImpactBps < 0n || evidence.priceImpactBps > policy.maxPriceImpactBps) return { accepted: false, reason: "Price impact exceeds policy" };
  if (evidence.availableDepthUsdG * 10_000n < evidence.inputUsdG * policy.minimumDepthMultipleBps) {
    return { accepted: false, reason: "Insufficient market depth for requested size" };
  }
  return { accepted: true };
}
