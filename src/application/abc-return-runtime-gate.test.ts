import test from "node:test";
import assert from "node:assert/strict";
import { productionGateEnabled } from "./vercel-runtime.js";

const env = (values: Record<string, string> = {}) => values as NodeJS.ProcessEnv;

test("ABC participant quote API gate is disabled by default", () => {
  assert.equal(productionGateEnabled("ABC_QUOTE_POLICY_ENABLED", env()), false);
  assert.equal(productionGateEnabled("ABC_QUOTE_POLICY_ENABLED", env({
    ABC_QUOTE_POLICY_ENABLED: "false",
    ABC_EMERGENCY_PAUSED: "false",
  })), false);
});

test("ABC participant quote API gate requires explicit enablement and emergency pause release", () => {
  assert.equal(productionGateEnabled("ABC_QUOTE_POLICY_ENABLED", env({
    ABC_QUOTE_POLICY_ENABLED: "true",
    ABC_EMERGENCY_PAUSED: "false",
  })), true);
  assert.equal(productionGateEnabled("ABC_QUOTE_POLICY_ENABLED", env({
    ABC_QUOTE_POLICY_ENABLED: "true",
    ABC_EMERGENCY_PAUSED: "true",
  })), false);
  assert.equal(productionGateEnabled("ABC_QUOTE_POLICY_ENABLED", env({
    ABC_QUOTE_POLICY_ENABLED: "true",
    ABC_EMERGENCY_PAUSED: "true",
  })), false);
  assert.equal(productionGateEnabled("ABC_QUOTE_POLICY_ENABLED", env({
    ABC_QUOTE_POLICY_ENABLED: "true",
  })), false);
});

test("ABC participant return API gate requires both explicit enablement and emergency pause release", () => {
  assert.equal(productionGateEnabled("ABC_PARTICIPANT_RETURN_ENABLED", env({
    ABC_PARTICIPANT_RETURN_ENABLED: "true",
    ABC_EMERGENCY_PAUSED: "false",
  })), true);
  assert.equal(productionGateEnabled("ABC_PARTICIPANT_RETURN_ENABLED", env({
    ABC_PARTICIPANT_RETURN_ENABLED: "true",
    ABC_EMERGENCY_PAUSED: "true",
  })), false);
  assert.equal(productionGateEnabled("ABC_PARTICIPANT_RETURN_ENABLED", env({
    ABC_PARTICIPANT_RETURN_ENABLED: "false",
    ABC_EMERGENCY_PAUSED: "false",
  })), false);
  assert.equal(productionGateEnabled("ABC_PARTICIPANT_RETURN_ENABLED", env()), false);
});
