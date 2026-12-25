export interface TreasuryReserves {
  available: bigint;
  committed: bigint;
  safety: bigint;
}
export interface Treasury {
  projectRecipient: string;
  creatorFeeBps: bigint;
  totalCreatorFeesReceived: bigint;
  reserves: TreasuryReserves;
}
export function availableBuybackUsdG(treasury: Treasury): bigint {
  const free = treasury.reserves.available - treasury.reserves.committed - treasury.reserves.safety;
  return free > 0n ? free : 0n;
}
export function validateCreatorFeeReceipt(input: {
  recipient: string; expectedRecipient: string; amountUsdG: bigint; eligibleTrade: boolean;
  transactionHash: string; finalized: boolean;
}): void {
  if (!input.eligibleTrade) throw new Error("Trade is not eligible for creator fees");
  if (!input.expectedRecipient || input.recipient.toLowerCase() !== input.expectedRecipient.toLowerCase()) throw new Error("Creator fee recipient mismatch");
  if (input.amountUsdG <= 0n) throw new Error("Creator fee must be positive");
  if (!input.transactionHash || !input.finalized) throw new Error("Creator fee receipt must be finalized");
}
export function recordCreatorFee(treasury: Treasury, amountUsdG: bigint): Treasury {
  if (amountUsdG <= 0n) throw new Error("Creator fee must be positive");
  return {
    ...treasury,
    totalCreatorFeesReceived: treasury.totalCreatorFeesReceived + amountUsdG,
    reserves: { ...treasury.reserves, available: treasury.reserves.available + amountUsdG },
  };
}
export function reserveBuyback(treasury: Treasury, amountUsdG: bigint): Treasury {
  if (amountUsdG <= 0n || amountUsdG > availableBuybackUsdG(treasury)) throw new Error("Insufficient uncommitted buyback reserve");
  return { ...treasury, reserves: { ...treasury.reserves, committed: treasury.reserves.committed + amountUsdG } };
}
export function releaseBuyback(treasury: Treasury, amountUsdG: bigint): Treasury {
  if (amountUsdG <= 0n || amountUsdG > treasury.reserves.committed) throw new Error("Invalid buyback release");
  return { ...treasury, reserves: { ...treasury.reserves, committed: treasury.reserves.committed - amountUsdG } };
}
