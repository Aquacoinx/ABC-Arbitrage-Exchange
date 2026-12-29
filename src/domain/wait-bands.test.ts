import test from "node:test";
import assert from "node:assert/strict";
import { WAIT_BANDS, resolveWaitBand } from "./wait-bands.js";

test("participant payout choices are the four approved six-hour bands", () => {
  assert.deepEqual(WAIT_BANDS.map((band) => band.label), [
    "1–6 hours", "6–12 hours", "12–18 hours", "18–24 hours",
  ]);
});

test("queue estimate is clamped to the selected band's minimum", () => {
  const result = resolveWaitBand("6_12_HOURS", 2 * 60 * 60 * 1_000);
  assert.equal(result.estimatedWaitMs, 6 * 60 * 60 * 1_000);
});

test("queue pressure inside a selected band sets the actual estimate", () => {
  const result = resolveWaitBand("12_18_HOURS", 15 * 60 * 60 * 1_000);
  assert.equal(result.estimatedWaitMs, 15 * 60 * 60 * 1_000);
});

test("queue pressure beyond the selected band is rejected, not silently repriced", () => {
  assert.throws(
    () => resolveWaitBand("1_6_HOURS", 7 * 60 * 60 * 1_000),
    /QUEUE_DELAY_EXCEEDS_SELECTED_WAIT_BAND/,
  );
});
