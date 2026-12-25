export interface MarketObservation {
  observedAt: number;
  priceUsdGNumerator: bigint;
  priceAbcDenominator: bigint;
  liquidityUsdG: bigint;
  executableDepthUsdG: bigint;
  volumeUsdG: bigint;
}
export interface MarketStatistics {
  latestPriceNumerator: bigint;
  latestPriceDenominator: bigint;
  liquidityUsdG: bigint;
  executableDepthUsdG: bigint;
  volumeUsdG: bigint;
  priceChangeBps: bigint;
  observationCount: number;
  windowStart: number;
  windowEnd: number;
}
export function calculateMarketStatistics(rows: readonly MarketObservation[]): MarketStatistics {
  if (rows.length < 2) throw new Error("At least two market observations are required");
  const sorted = [...rows].sort((a,b)=>a.observedAt-b.observedAt);
  for (const r of sorted) {
    if (r.priceUsdGNumerator <= 0n || r.priceAbcDenominator <= 0n || r.liquidityUsdG < 0n || r.executableDepthUsdG < 0n || r.volumeUsdG < 0n) throw new Error("Invalid market observation");
  }
  const first = sorted[0]!;
  const last = sorted[sorted.length-1]!;
  const changeNumerator = last.priceUsdGNumerator * first.priceAbcDenominator - first.priceUsdGNumerator * last.priceAbcDenominator;
  const changeDenominator = first.priceUsdGNumerator * last.priceAbcDenominator;
  const priceChangeBps = changeNumerator * 10_000n / changeDenominator;
  return {
    latestPriceNumerator:last.priceUsdGNumerator, latestPriceDenominator:last.priceAbcDenominator,
    liquidityUsdG:last.liquidityUsdG, executableDepthUsdG:last.executableDepthUsdG,
    volumeUsdG:sorted.reduce((sum,r)=>sum+r.volumeUsdG,0n), priceChangeBps,
    observationCount:sorted.length, windowStart:first.observedAt, windowEnd:last.observedAt,
  };
}
export interface CyclePerformance { netReturnBps: bigint; settlementMs: number; completedAt: number; }
export function calculatePerformance(cycles: readonly CyclePerformance[]) {
  if (!cycles.length) return { completedCycles:0, averageNetReturnBps:0n, successRateBps:0n, averageSettlementMs:0 };
  if (cycles.some(c=>c.settlementMs < 0 || c.netReturnBps < -100_000n)) throw new Error("Invalid cycle performance record");
  const successes=cycles.filter(c=>c.netReturnBps>0n).length;
  return { completedCycles:cycles.length,
    averageNetReturnBps:cycles.reduce((s,c)=>s+c.netReturnBps,0n)/BigInt(cycles.length),
    successRateBps:BigInt(successes)*10_000n/BigInt(cycles.length),
    averageSettlementMs:Math.floor(cycles.reduce((s,c)=>s+c.settlementMs,0)/cycles.length) };
}
