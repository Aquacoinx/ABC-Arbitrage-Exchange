import { DEFAULT_ARBITRAGE_ALLOCATION_BPS } from "./fees.js";

export interface TreasuryReserves {
  buyback: bigint;
  tradingFloat: bigint;
  safety: bigint;
  operations: bigint;
  committed: bigint;
}
export interface Treasury {
  projectRecipient: string;
  creatorFeeBps: bigint;
  arbitrageAllocationBps: bigint;
  totalCreatorFeesReceived: bigint;
  reserves: TreasuryReserves;
}
export function emptyTreasury(): Treasury {
  return { projectRecipient: "", creatorFeeBps: 270n, arbitrageAllocationBps: DEFAULT_ARBITRAGE_ALLOCATION_BPS,
    totalCreatorFeesReceived: 0n,
    reserves: { buyback: 0n, tradingFloat: 0n, safety: 0n, operations: 0n, committed: 0n } };
}
export function availableBuybackUsdG(t: Treasury): bigint {
  const n = t.reserves.buyback - t.reserves.committed;
  return n > 0n ? n : 0n;
}
/** Credits only actual, verified project-wallet receipts. The allocation is applied to project revenue, never to gross trade volume. */
export function recordVerifiedReceipt(
  t: Treasury,
  amountUsdG: bigint,
  arbitrageAllocationBps = t.arbitrageAllocationBps,
): Treasury {
  if (amountUsdG <= 0n) throw new Error("Creator fee must be positive");
  if (arbitrageAllocationBps < 0n || arbitrageAllocationBps > 10_000n) {
    throw new Error("Arbitrage allocation must be between 0 and 10000 basis points");
  }
  const buyback = amountUsdG * arbitrageAllocationBps / 10_000n;
  const retained = amountUsdG - buyback;
  return {
    ...t,
    arbitrageAllocationBps,
    totalCreatorFeesReceived: t.totalCreatorFeesReceived + amountUsdG,
    reserves: {
      ...t.reserves,
      buyback: t.reserves.buyback + buyback,
      operations: t.reserves.operations + retained,
    },
  };
}
export function allocate(t: Treasury, a: { buyback: bigint; tradingFloat: bigint; safety: bigint; operations: bigint }): Treasury {
  const values = Object.values(a);
  if (values.some(v => v < 0n) || values.reduce((x,y)=>x+y,0n) > t.reserves.buyback) throw new Error("Invalid treasury allocation");
  return { ...t, reserves: { ...t.reserves, ...a } };
}
export function validateCreatorFeeReceipt(input: { recipient: string; expectedRecipient: string; amountUsdG: bigint; eligibleTrade: boolean; transactionHash: string; finalized: boolean }): void {
  if (!input.eligibleTrade) throw new Error("Trade is not eligible for creator fees");
  if (!input.expectedRecipient || input.recipient.toLowerCase() !== input.expectedRecipient.toLowerCase()) throw new Error("Creator fee recipient mismatch");
  if (input.amountUsdG <= 0n) throw new Error("Creator fee must be positive");
  if (!input.transactionHash || !input.finalized) throw new Error("Creator fee receipt must be finalized");
}
export function reserveBuyback(t: Treasury, amount: bigint): Treasury {
  if (amount <= 0n || amount > availableBuybackUsdG(t)) throw new Error("Insufficient uncommitted buyback reserve");
  return { ...t, reserves: { ...t.reserves, committed: t.reserves.committed + amount } };
}
export function releaseBuyback(t: Treasury, amount: bigint): Treasury {
  if (amount <= 0n || amount > t.reserves.committed) throw new Error("Invalid buyback release");
  return { ...t, reserves: { ...t.reserves, committed: t.reserves.committed - amount } };
}
