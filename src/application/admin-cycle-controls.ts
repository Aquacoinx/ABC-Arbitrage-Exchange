export type AdminCycleAction =
  | { type: "APPROVE_EARLY" }
  | { type: "EXTEND_WAIT"; minutes: number }
  | { type: "CANCEL_PAYOUT" };

export interface AdminCycleSnapshot {
  id: string;
  status: string;
  holdEligibleAt: Date;
  returnTxHash: string | null;
  payoutTxHash: string | null;
}

export type AdminCycleMutation =
  | { kind: "UPDATE_HOLD"; status: "HOLD_ELIGIBLE"; holdEligibleAt: Date }
  | { kind: "UPDATE_HOLD"; status: "PURCHASE_VERIFIED" | "HOLD_ELIGIBLE"; holdEligibleAt: Date }
  | { kind: "CANCEL_PAYOUT"; status: "CANCEL_PENDING" }
  | { kind: "NOOP"; status: "CANCEL_PENDING" };

export function planAdminCycleMutation(
  cycle: AdminCycleSnapshot,
  action: AdminCycleAction,
  now: Date,
): AdminCycleMutation {
  if (!Number.isFinite(now.getTime())) throw new Error("INVALID_ADMIN_ACTION_TIME");

  if (action.type === "APPROVE_EARLY") {
    if (cycle.status !== "PURCHASE_VERIFIED" && cycle.status !== "HOLD_ELIGIBLE") {
      throw new Error("EARLY_APPROVAL_NOT_ALLOWED_FOR_CYCLE_STATUS");
    }
    if (cycle.returnTxHash || cycle.payoutTxHash) {
      throw new Error("EARLY_APPROVAL_NOT_ALLOWED_AFTER_RETURN_OR_PAYOUT");
    }
    if (cycle.holdEligibleAt.getTime() <= now.getTime()) {
      throw new Error("CYCLE_ALREADY_HOLD_ELIGIBLE");
    }
    return { kind: "UPDATE_HOLD", status: "HOLD_ELIGIBLE", holdEligibleAt: new Date(now) };
  }

  if (action.type === "EXTEND_WAIT") {
    if (cycle.status !== "PURCHASE_VERIFIED" && cycle.status !== "HOLD_ELIGIBLE") {
      throw new Error("WAIT_EXTENSION_NOT_ALLOWED_FOR_CYCLE_STATUS");
    }
    if (cycle.returnTxHash || cycle.payoutTxHash) {
      throw new Error("WAIT_EXTENSION_NOT_ALLOWED_AFTER_RETURN_OR_PAYOUT");
    }
    if (!Number.isInteger(action.minutes) || action.minutes < 1 || action.minutes > 1_440) {
      throw new Error("ADMIN_WAIT_EXTENSION_OUT_OF_RANGE");
    }
    const base = Math.max(cycle.holdEligibleAt.getTime(), now.getTime());
    return {
      kind: "UPDATE_HOLD",
      status: cycle.status as "PURCHASE_VERIFIED" | "HOLD_ELIGIBLE",
      holdEligibleAt: new Date(base + action.minutes * 60_000),
    };
  }

  if (cycle.status === "CANCEL_PENDING") return { kind: "NOOP", status: "CANCEL_PENDING" };
  if (cycle.status !== "PAYOUT_QUEUED") {
    throw new Error("MANUAL_CANCELLATION_REQUIRES_VERIFIED_RETURN_AND_QUEUED_PAYOUT");
  }
  if (cycle.payoutTxHash) throw new Error("CANCELLATION_NOT_ALLOWED_AFTER_PAYOUT_SUBMISSION");
  return { kind: "CANCEL_PAYOUT", status: "CANCEL_PENDING" };
}
