export type Asset = "USDG" | "ABC";

export interface Amount {
  asset: Asset;
  atomic: bigint;
  decimals: number;
}

export function amount(asset: Asset, atomic: bigint, decimals: number): Amount {
  if (atomic < 0n) throw new Error("Amount cannot be negative");
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 36) {
    throw new Error("Invalid decimals");
  }
  return { asset, atomic, decimals };
}

export function addAmounts(a: Amount, b: Amount): Amount {
  if (a.asset !== b.asset || a.decimals !== b.decimals) {
    throw new Error("Cannot add amounts with different assets or decimals");
  }
  return amount(a.asset, a.atomic + b.atomic, a.decimals);
}
