import { PROJECT } from "../../config/project.js";

export interface CreatorFeeReceipt {
  receiptId: string;
  tradeId: string;
  asset: "USDG";
  amountAtomic: bigint;
  feeBps: 300;
  recipient: "ABC_PROJECT";
  verifiedOnChain: boolean;
  receivedAt: string;
}

/** Record only actual USDG receipts. This function does not estimate or accrue fees from volume. */
export function validateCreatorFeeReceipt(receipt: CreatorFeeReceipt): void {
  if (!receipt.receiptId || !receipt.tradeId) throw new Error("Receipt and trade IDs are required");
  if (receipt.amountAtomic <= 0n) throw new Error("Receipt amount must be positive");
  if (receipt.asset !== PROJECT.creatorFeeSettlementAsset) throw new Error("Creator fee must settle in USDG");
  if (receipt.feeBps !== PROJECT.creatorFeeBps) throw new Error("Unexpected creator fee rate");
  if (receipt.recipient !== PROJECT.feeRecipient) throw new Error("Fee recipient is not the ABC project");
  if (!receipt.verifiedOnChain) throw new Error("Unverified fee receipts cannot fund treasury reserves");
  if (Number.isNaN(Date.parse(receipt.receivedAt))) throw new Error("Invalid receipt timestamp");
}
