import test from "node:test";
import assert from "node:assert/strict";
import { cancellationTransition } from "./abc-inventory-lifecycle.js";

test("cancel before deposit request closes cycle without a token refund",()=>assert.equal(cancellationTransition("HOLDING"),"CANCELLED"));
test("cancel during deposit request waits for possible inbound transfer",()=>assert.equal(cancellationTransition("DEPOSIT_REQUESTED"),"CANCEL_REQUESTED"));
test("cancel after verified deposit queues exact ABC principal refund",()=>assert.equal(cancellationTransition("DEPOSIT_VERIFIED"),"CANCEL_REFUND_QUEUED"));
test("cancel before return broadcast releases route to principal refund",()=>assert.equal(cancellationTransition("RETURN_QUEUED"),"CANCEL_REFUND_QUEUED"));
test("cancel after return broadcast preserves submitted state until receipt finality",()=>assert.equal(cancellationTransition("RETURN_SUBMITTED"),"RETURN_SUBMITTED"));
test("completed settlement cannot be cancelled",()=>assert.throws(()=>cancellationTransition("SETTLED"),/ABC_CYCLE_NOT_CANCELLABLE/));
test("repeated cancellation is idempotent for pending cancellation stages",()=>{
 assert.equal(cancellationTransition("CANCEL_REQUESTED"),"CANCEL_REQUESTED");
 assert.equal(cancellationTransition("CANCEL_REFUND_QUEUED"),"CANCEL_REFUND_QUEUED");
 assert.equal(cancellationTransition("CANCEL_REFUND_SUBMITTED"),"CANCEL_REFUND_SUBMITTED");
});
