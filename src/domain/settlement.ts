export interface SettlementEvidence {
  tradeId: string;
  wallet: string;
  abcReceivedAtomic: bigint;
  usdgPaidAtomic: bigint;
  transactionHash: string | null;
  confirmed: boolean;
  finalized: boolean;
}

export function validateSettlement(evidence: SettlementEvidence): void {
  if (!evidence.tradeId || !evidence.wallet) throw new Error("Trade and wallet identifiers are required");
  if (evidence.abcReceivedAtomic <= 0n || evidence.usdgPaidAtomic <= 0n) throw new Error("Settlement quantities must be positive");
  if (!evidence.transactionHash) throw new Error("Settlement transaction hash is required");
  if (!evidence.confirmed || !evidence.finalized) throw new Error("Settlement must be confirmed and finalized");
}

/** Idempotency guard for a caller-maintained settlement ledger. */
export function assertNotPreviouslySettled(tradeId: string, settledTradeIds: ReadonlySet<string>): void {
  if (settledTradeIds.has(tradeId)) throw new Error("Trade has already been settled");
}
