import test from "node:test";
import assert from "node:assert/strict";
import { calculateMarketStatistics, calculatePerformance } from "./statistics.js";
test("calculates market movement, volume, liquidity and depth from ordered observations",()=>{const s=calculateMarketStatistics([
{observedAt:2,priceUsdGNumerator:110n,priceAbcDenominator:1n,liquidityUsdG:900n,executableDepthUsdG:300n,volumeUsdG:40n},
{observedAt:1,priceUsdGNumerator:100n,priceAbcDenominator:1n,liquidityUsdG:800n,executableDepthUsdG:250n,volumeUsdG:20n}]);assert.equal(s.priceChangeBps,1000n);assert.equal(s.volumeUsdG,60n);assert.equal(s.liquidityUsdG,900n);});
test("calculates completed-cycle return and settlement performance",()=>{const p=calculatePerformance([{netReturnBps:300n,settlementMs:1000,completedAt:2},{netReturnBps:-100n,settlementMs:3000,completedAt:3}]);assert.equal(p.completedCycles,2);assert.equal(p.averageNetReturnBps,100n);assert.equal(p.successRateBps,5000n);assert.equal(p.averageSettlementMs,2000);});
