export const ABC_CREATOR_FEE_BPS = 300n;
export interface EligibleTradeFee {
  tradeId: string;
  notionalUsdG: bigint;
  eligible: boolean;
}
export function calculateCreatorFeeUsdG(trade: EligibleTradeFee): bigint {
  if (!trade.eligible) return 0n;
  if (!trade.tradeId || trade.notionalUsdG < 0n) throw new Error("Invalid eligible trade");
  return trade.notionalUsdG * ABC_CREATOR_FEE_BPS / 10_000n;
}
