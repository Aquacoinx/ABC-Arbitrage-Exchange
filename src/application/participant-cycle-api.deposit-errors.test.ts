import test from "node:test";
import assert from "node:assert/strict";
import { abcDepositVerificationFailure } from "./participant-cycle-api.js";

test("cross-cycle duplicate finalized deposit event is a permanent conflict, not a retryable outage", async () => {
  const response = abcDepositVerificationFailure({ code: "23505", message: "unique constraint violation" });
  assert.equal(response.status, 409);
  assert.deepEqual(await response.json(), { error: "ABC_DEPOSIT_EVENT_ALREADY_CREDITED" });
});

test("expired or unexpected ABC deposit events are permanent conflicts", async () => {
  for (const message of ["ABC_DEPOSIT_EXPIRED", "ABC_DEPOSIT_NOT_EXPECTED"]) {
    const response = abcDepositVerificationFailure(new Error(message));
    assert.equal(response.status, 409);
  }
});

test("unexpected ABC deposit infrastructure errors remain service unavailable", async () => {
  const response = abcDepositVerificationFailure(new Error("database connection lost"));
  assert.equal(response.status, 503);
});
