export type UsdgAtomic = bigint;
export type AbcAtomic = bigint;
export function assertNonNegative(value: bigint, label: string): void {
  if (value < 0n) throw new Error(label + " cannot be negative");
}
export function basisPointsOf(numerator: bigint, denominator: bigint): bigint {
  if (denominator <= 0n) throw new Error("Denominator must be positive");
  return numerator * 10_000n / denominator;
}
