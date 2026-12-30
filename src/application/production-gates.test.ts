import test from "node:test";
import assert from "node:assert/strict";
import { productionGateEnabled } from "./vercel-runtime.js";

const gates = [
  "ABC_QUOTE_POLICY_ENABLED",
  "ABC_PARTICIPANT_PURCHASE_ENABLED",
  "ABC_PARTICIPANT_RETURN_ENABLED",
] as const;

test("global emergency pause overrides every participant transaction gate", () => {
  for (const gate of gates) {
    assert.equal(productionGateEnabled(gate, {
      ABC_EMERGENCY_PAUSED: "true",
      [gate]: "true",
    }), false);
  }
});

test("participant transaction gates fail closed when emergency pause is unset", () => {
  for (const gate of gates) {
    assert.equal(productionGateEnabled(gate, { [gate]: "true" }), false);
  }
});

test("a participant gate opens only with explicit unpause and its own flag", () => {
  for (const gate of gates) {
    assert.equal(productionGateEnabled(gate, {
      ABC_EMERGENCY_PAUSED: "false",
      [gate]: "true",
    }), true);
    assert.equal(productionGateEnabled(gate, {
      ABC_EMERGENCY_PAUSED: "false",
      [gate]: "false",
    }), false);
  }
});
