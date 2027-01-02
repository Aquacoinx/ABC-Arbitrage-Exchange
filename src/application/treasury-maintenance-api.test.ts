import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { isAuthorizedMaintenanceRequest, participantCycleAutomationEnabled, payoutWorkerFailed } from "./treasury-maintenance-api.js";

test("payout health fails when any payout attempt failed", () => {
  assert.equal(payoutWorkerFailed({
    status: "AUTOMATED",
    execution: { scanned: 3, submitted: 1, alreadySubmitted: 1, skipped: 0, failed: 1 },
  }), true);
});

test("payout health fails when worker configuration is incomplete", () => {
  assert.equal(payoutWorkerFailed({
    status: "CONFIGURATION_INCOMPLETE",
    missing: ["ABC_PAYOUT_VAULT_ADDRESS"],
  }), true);
});

test("payout health remains healthy for disabled automation with no failed attempts", () => {
  assert.equal(payoutWorkerFailed({
    status: "DISABLED",
    execution: { scanned: 0, submitted: 0, alreadySubmitted: 0, skipped: 0, failed: 0 },
  }), false);
});

test("payout health remains healthy while submitted transactions await receipt finality", () => {
  assert.equal(payoutWorkerFailed({
    status: "AUTOMATED",
    reconciliation: { scanned: 2, finalized: 0, pending: 2, rejected: 0, referralsPending: 0 },
    execution: { scanned: 0, submitted: 0, alreadySubmitted: 0, skipped: 0, failed: 0 },
  }), false);
});

test("scheduler bearer authentication accepts only the exact configured secret value", () => {
  const request = new Request("https://example.test/api/cron/treasury-maintenance", {
    method: "POST",
    headers: { authorization: "Bearer shared-secret-value" },
  });
  assert.equal(isAuthorizedMaintenanceRequest(request, "shared-secret-value"), true);
  assert.equal(isAuthorizedMaintenanceRequest(request, "different-secret-value"), false);
  assert.equal(isAuthorizedMaintenanceRequest(request, null), false);
});

test("payout health fails when submitted payout evidence is rejected", () => {
  assert.equal(payoutWorkerFailed({
    status: "AUTOMATED",
    reconciliation: { scanned: 1, finalized: 0, pending: 0, rejected: 1, referralsPending: 0 },
    execution: { scanned: 0, submitted: 0, alreadySubmitted: 0, skipped: 0, failed: 0 },
  }), true);
});

test("participant deposit requests stay disabled until returns are enabled and the emergency pause is lifted", () => {
  assert.equal(participantCycleAutomationEnabled({ ABC_PARTICIPANT_RETURN_ENABLED: "false", ABC_EMERGENCY_PAUSED: "true" } as NodeJS.ProcessEnv), false);
  assert.equal(participantCycleAutomationEnabled({ ABC_PARTICIPANT_RETURN_ENABLED: "true", ABC_EMERGENCY_PAUSED: "true" } as NodeJS.ProcessEnv), false);
  assert.equal(participantCycleAutomationEnabled({ ABC_PARTICIPANT_RETURN_ENABLED: "true", ABC_EMERGENCY_PAUSED: "false" } as NodeJS.ProcessEnv), true);
});

test("ABC treasury maintenance is scheduled through the protected production path every 15 minutes", () => {
  const config = JSON.parse(readFileSync(new URL("../../vercel.json", import.meta.url), "utf8")) as {
    schedules?: Record<string, { schedule?: string; path?: string; requestMethod?: string }>;
  };
  assert.deepEqual(config.schedules?.["abc-treasury-maintenance"], {
    schedule: "*/15 * * * *",
    path: "/api/cron/treasury-maintenance",
    requestMethod: "POST",
  });
});
