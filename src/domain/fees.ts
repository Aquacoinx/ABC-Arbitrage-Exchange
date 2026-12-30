export const PONS_HOOK_FEE_BPS = 100n;
export const PONS_CREATOR_TAX_BPS = 200n;
export const PONS_PROTOCOL_HOOK_SHARE_BPS = 3_000n;
export const PONS_CREATOR_HOOK_SHARE_BPS = 7_000n;
export const PONS_TOTAL_TRADE_FEE_BPS = 300n;
export const ABC_PROJECT_FEE_BPS = 270n;
export const ABC_PONS_PROTOCOL_FEE_BPS = 30n;
/** Current policy: 80% of actual project fee receipts are allocated to arbitrage. */
export const ARBITRAGE_ALLOCATION_BPS = 8_000n;
const BPS_DENOMINATOR = 10_000n;

export interface EligibleTradeFee { tradeId: string; notionalUsdG: bigint; eligible: boolean; }
export interface PonsFeeBreakdown {
  totalFeeUsdG: bigint; creatorTaxUsdG: bigint; hookFeeUsdG: bigint;
  projectHookShareUsdG: bigint; ponsProtocolShareUsdG: bigint;
  projectRevenueUsdG: bigint; arbitrageAllocationUsdG: bigint; retainedProjectUsdG: bigint;
}

/** Pons charges 3% total: 2% creator tax plus 1% hook fee; 30% of hook fee goes to Pons. */
export function calculatePonsFeeBreakdown(trade: EligibleTradeFee): PonsFeeBreakdown {
  if (!trade.tradeId || trade.notionalUsdG < 0n) throw new Error("Invalid eligible trade");
  if (!trade.eligible) return {
    totalFeeUsdG: 0n, creatorTaxUsdG: 0n, hookFeeUsdG: 0n,
    projectHookShareUsdG: 0n, ponsProtocolShareUsdG: 0n,
    projectRevenueUsdG: 0n, arbitrageAllocationUsdG: 0n, retainedProjectUsdG: 0n,
  };
  const creatorTaxUsdG = trade.notionalUsdG * PONS_CREATOR_TAX_BPS / BPS_DENOMINATOR;
  const hookFeeUsdG = trade.notionalUsdG * PONS_HOOK_FEE_BPS / BPS_DENOMINATOR;
  const ponsProtocolShareUsdG = hookFeeUsdG * PONS_PROTOCOL_HOOK_SHARE_BPS / BPS_DENOMINATOR;
  const projectHookShareUsdG = hookFeeUsdG - ponsProtocolShareUsdG;
  const projectRevenueUsdG = creatorTaxUsdG + projectHookShareUsdG;
  const totalFeeUsdG = creatorTaxUsdG + hookFeeUsdG;
  const arbitrageAllocationUsdG = projectRevenueUsdG * ARBITRAGE_ALLOCATION_BPS / BPS_DENOMINATOR;
  return { totalFeeUsdG, creatorTaxUsdG, hookFeeUsdG, projectHookShareUsdG, ponsProtocolShareUsdG,
    projectRevenueUsdG, arbitrageAllocationUsdG, retainedProjectUsdG: projectRevenueUsdG - arbitrageAllocationUsdG };
}

/** Allocate the incremental amount needed to keep cumulative receipts at the exact configured percentage. */
export function cumulativeAllocationDelta(previousTotal: bigint, newReceipt: bigint, allocationBps = ARBITRAGE_ALLOCATION_BPS): bigint {
  if (previousTotal < 0n || newReceipt <= 0n || allocationBps < 0n || allocationBps > BPS_DENOMINATOR) {
    throw new Error("Invalid cumulative fee allocation");
  }
  const previousAllocation = previousTotal * allocationBps / BPS_DENOMINATOR;
  const nextAllocation = (previousTotal + newReceipt) * allocationBps / BPS_DENOMINATOR;
  return nextAllocation - previousAllocation;
}

/** Project-owned revenue is 2.7%; this function never counts Pons's share as project income. */
export function calculateCreatorFeeUsdG(trade: EligibleTradeFee): bigint {
  return calculatePonsFeeBreakdown(trade).projectRevenueUsdG;
}
