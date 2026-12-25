export const PONS_HOOK_FEE_BPS = 100n;
export const PONS_CREATOR_TAX_BPS = 200n;
export const PONS_PROTOCOL_HOOK_SHARE_BPS = 3_000n;
export const PONS_CREATOR_HOOK_SHARE_BPS = 7_000n;
export const PONS_TOTAL_TRADE_FEE_BPS = 300n;
export const ABC_PROJECT_FEE_BPS = 270n;
export const ABC_PONS_PROTOCOL_FEE_BPS = 30n;
export const DEFAULT_ARBITRAGE_ALLOCATION_BPS = 8_000n;
const BPS_DENOMINATOR = 10_000n;

export interface EligibleTradeFee {
  tradeId: string;
  notionalUsdG: bigint;
  eligible: boolean;
}

export interface PonsFeeBreakdown {
  totalFeeUsdG: bigint;
  creatorTaxUsdG: bigint;
  hookFeeUsdG: bigint;
  projectHookShareUsdG: bigint;
  ponsProtocolShareUsdG: bigint;
  projectRevenueUsdG: bigint;
  arbitrageAllocationUsdG: bigint;
  retainedProjectUsdG: bigint;
}

export function calculatePonsFeeBreakdown(
  trade: EligibleTradeFee,
  arbitrageAllocationBps = DEFAULT_ARBITRAGE_ALLOCATION_BPS,
): PonsFeeBreakdown {
  if (!trade.tradeId || trade.notionalUsdG < 0n) throw new Error("Invalid eligible trade");
  if (arbitrageAllocationBps < 0n || arbitrageAllocationBps > BPS_DENOMINATOR) {
    throw new Error("Arbitrage allocation must be between 0 and 10000 basis points");
  }
  if (!trade.eligible) {
    return {
      totalFeeUsdG: 0n, creatorTaxUsdG: 0n, hookFeeUsdG: 0n,
      projectHookShareUsdG: 0n, ponsProtocolShareUsdG: 0n,
      projectRevenueUsdG: 0n, arbitrageAllocationUsdG: 0n, retainedProjectUsdG: 0n,
    };
  }

  const creatorTaxUsdG = trade.notionalUsdG * PONS_CREATOR_TAX_BPS / BPS_DENOMINATOR;
  const hookFeeUsdG = trade.notionalUsdG * PONS_HOOK_FEE_BPS / BPS_DENOMINATOR;
  const ponsProtocolShareUsdG = hookFeeUsdG * PONS_PROTOCOL_HOOK_SHARE_BPS / BPS_DENOMINATOR;
  const projectHookShareUsdG = hookFeeUsdG - ponsProtocolShareUsdG;
  const projectRevenueUsdG = creatorTaxUsdG + projectHookShareUsdG;
  const totalFeeUsdG = creatorTaxUsdG + hookFeeUsdG;
  const arbitrageAllocationUsdG = projectRevenueUsdG * arbitrageAllocationBps / BPS_DENOMINATOR;

  return {
    totalFeeUsdG, creatorTaxUsdG, hookFeeUsdG, projectHookShareUsdG,
    ponsProtocolShareUsdG, projectRevenueUsdG, arbitrageAllocationUsdG,
    retainedProjectUsdG: projectRevenueUsdG - arbitrageAllocationUsdG,
  };
}

/** Project-owned revenue is 2.7%: 2.0% creator tax plus 0.7% of the 1% hook fee. */
export function calculateCreatorFeeUsdG(
  trade: EligibleTradeFee,
  arbitrageAllocationBps = DEFAULT_ARBITRAGE_ALLOCATION_BPS,
): bigint {
  return calculatePonsFeeBreakdown(trade, arbitrageAllocationBps).projectRevenueUsdG;
}
