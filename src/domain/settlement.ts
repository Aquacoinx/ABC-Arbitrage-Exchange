export interface SettlementEvidence {
  tradeId: string;
  wallet: string;
  abcReceivedAtomic: bigint;
  usdgPaidAtomic: bigint;
  transactionHash: string | null;
  confirmed: boolean;
  finalized: boolean;
}

export interface ExpectedSettlement {
  tradeId: string;
  projectWallet: string;
  usdgPaidAtomic: bigint;
  abcReceivedAtomic: bigint;
}

export function validateSettlement(evidence: SettlementEvidence): void {
  if (!evidence.tradeId || !/^0x[0-9a-fA-F]{40}$/.test(evidence.wallet)) throw new Error("Trade and valid EVM wallet identifiers are required");
  if (evidence.abcReceivedAtomic <= 0n || evidence.usdgPaidAtomic <= 0n) throw new Error("Settlement quantities must be positive");
  if (!evidence.transactionHash || !/^0x[0-9a-fA-F]{64}$/.test(evidence.transactionHash)) throw new Error("A valid EVM settlement transaction hash is required");
  if (!evidence.confirmed || !evidence.finalized) throw new Error("Settlement must be confirmed and finalized");
}

/** Exact quote-to-settlement check. Evidence must identify the project recipient and match both promised atomic amounts. */
export function validateSettlementAgainstQuote(
  evidence: SettlementEvidence,
  expected: ExpectedSettlement,
): void {
  validateSettlement(evidence);
  if (!expected.tradeId || evidence.tradeId !== expected.tradeId) {
    throw new Error("Settlement trade identity does not match the issued quote");
  }
  if (!/^0x[0-9a-fA-F]{40}$/.test(expected.projectWallet) || evidence.wallet.toLowerCase() !== expected.projectWallet.toLowerCase()) {
    throw new Error("Settlement recipient does not match the project wallet");
  }
  if (evidence.usdgPaidAtomic !== expected.usdgPaidAtomic) {
    throw new Error("Project USDG payment does not match the quoted amount");
  }
  if (evidence.abcReceivedAtomic !== expected.abcReceivedAtomic) {
    throw new Error("Project ABC receipt does not match the quoted amount");
  }
}

/** Idempotency guard for a caller-maintained settlement ledger. */
export function assertNotPreviouslySettled(tradeId: string, settledTradeIds: ReadonlySet<string>): void {
  if (settledTradeIds.has(tradeId)) throw new Error("Trade has already been settled");
}
