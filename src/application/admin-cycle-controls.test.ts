import { test } from "node:test";
import assert from "node:assert/strict";
import { planAdminCycleMutation, type AdminCycleSnapshot } from "./admin-cycle-controls.js";

const now = new Date("2026-12-29T12:00:00.000Z");
function cycle(overrides: Partial<AdminCycleSnapshot> = {}): AdminCycleSnapshot {
  return {
    id: "5a7c8f20-7c65-4f18-9e20-7e8d8fdbf001",
    status: "PURCHASE_VERIFIED",
    holdEligibleAt: new Date("2026-12-29T13:00:00.000Z"),
    returnTxHash: null,
    payoutTxHash: null,
    ...overrides,
  };
}

test("manual early approval only advances a pre-return cycle to now", () => {
  const result = planAdminCycleMutation(cycle(), { type: "APPROVE_EARLY" }, now);
  assert.equal(result.kind, "UPDATE_HOLD");
  assert.equal(result.status, "HOLD_ELIGIBLE");
  assert.equal(result.holdEligibleAt.toISOString(), now.toISOString());
});

test("manual early approval rejects a cycle that is already eligible", () => {
  assert.throws(
    () => planAdminCycleMutation(cycle({ holdEligibleAt: now }), { type: "APPROVE_EARLY" }, now),
    /CYCLE_ALREADY_HOLD_ELIGIBLE/,
  );
});

test("manual wait extension adds minutes after the later of now and current eligibility", () => {
  const result = planAdminCycleMutation(cycle(), { type: "EXTEND_WAIT", minutes: 30 }, now);
  assert.equal(result.kind, "UPDATE_HOLD");
  if (result.kind !== "UPDATE_HOLD") throw new Error("Expected an updated hold");
  assert.equal(result.holdEligibleAt.toISOString(), "2026-12-29T13:30:00.000Z");
});

test("manual wait extension rejects invalid durations and post-return cycles", () => {
  assert.throws(() => planAdminCycleMutation(cycle(), { type: "EXTEND_WAIT", minutes: 0 }, now), /OUT_OF_RANGE/);
  assert.throws(
    () => planAdminCycleMutation(cycle({ status: "PAYOUT_QUEUED", returnTxHash: "0xabc" }), { type: "EXTEND_WAIT", minutes: 10 }, now),
    /NOT_ALLOWED_FOR_CYCLE_STATUS/,
  );
});

test("manual cancellation moves only queued verified-return payouts to cancellation priority", () => {
  const result = planAdminCycleMutation(
    cycle({ status: "PAYOUT_QUEUED", returnTxHash: "0xabc" }),
    { type: "CANCEL_PAYOUT" },
    now,
  );
  assert.deepEqual(result, { kind: "CANCEL_PAYOUT", status: "CANCEL_PENDING" });
});

test("manual cancellation is idempotent and rejects submitted payouts or pre-return cycles", () => {
  assert.deepEqual(
    planAdminCycleMutation(cycle({ status: "CANCEL_PENDING" }), { type: "CANCEL_PAYOUT" }, now),
    { kind: "NOOP", status: "CANCEL_PENDING" },
  );
  assert.throws(
    () => planAdminCycleMutation(cycle(), { type: "CANCEL_PAYOUT" }, now),
    /REQUIRES_VERIFIED_RETURN/,
  );
  assert.throws(
    () => planAdminCycleMutation(cycle({ status: "PAYOUT_QUEUED", payoutTxHash: "0xdef" }), { type: "CANCEL_PAYOUT" }, now),
    /AFTER_PAYOUT_SUBMISSION/,
  );
});
