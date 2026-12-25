export type ReserveName = "buyback" | "tradingFloat" | "safety" | "operations";

export interface Reserves {
  buyback: bigint;
  tradingFloat: bigint;
  safety: bigint;
  operations: bigint;
}

export interface Treasury {
  verifiedReceipts: bigint;
  reserves: Reserves;
  committedBuybacks: bigint;
}

export function emptyTreasury(): Treasury {
  return {
    verifiedReceipts: 0n,
    reserves: { buyback: 0n, tradingFloat: 0n, safety: 0n, operations: 0n },
    committedBuybacks: 0n,
  };
}

export function allocate(
  treasury: Treasury,
  allocations: Reserves,
): Treasury {
  for (const value of Object.values(allocations)) {
    if (value < 0n) throw new Error("Reserve allocation cannot be negative");
  }
  const total = Object.values(allocations).reduce((sum, value) => sum + value, 0n);
  const available = treasury.verifiedReceipts -
    Object.values(treasury.reserves).reduce((sum, value) => sum + value, 0n);
  if (total > available) throw new Error("Insufficient unallocated verified USDG");
  return {
    ...treasury,
    reserves: {
      buyback: treasury.reserves.buyback + allocations.buyback,
      tradingFloat: treasury.reserves.tradingFloat + allocations.tradingFloat,
      safety: treasury.reserves.safety + allocations.safety,
      operations: treasury.reserves.operations + allocations.operations,
    },
  };
}

export function recordVerifiedReceipt(treasury: Treasury, amountAtomic: bigint): Treasury {
  if (amountAtomic <= 0n) throw new Error("Receipt must be positive");
  return { ...treasury, verifiedReceipts: treasury.verifiedReceipts + amountAtomic };
}

export function availableBuybackUsdG(treasury: Treasury): bigint {
  const available = treasury.reserves.buyback - treasury.committedBuybacks;
  return available > 0n ? available : 0n;
}

export function commitBuyback(treasury: Treasury, amountAtomic: bigint): Treasury {
  if (amountAtomic <= 0n) throw new Error("Buyback commitment must be positive");
  if (amountAtomic > availableBuybackUsdG(treasury)) {
    throw new Error("Buyback exceeds uncommitted USDG buyback reserve");
  }
  return { ...treasury, committedBuybacks: treasury.committedBuybacks + amountAtomic };
}
