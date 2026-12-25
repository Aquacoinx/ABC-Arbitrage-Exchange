import test from "node:test";
import assert from "node:assert/strict";
import { transitionTrader } from "./queue.js";

test("allows the normal analysis-to-settlement progression", () => {
  assert.equal(transitionTrader("registered", "queued"), "queued");
  assert.equal(transitionTrader("queued", "analysing"), "analysing");
  assert.equal(transitionTrader("analysing", "quoted"), "quoted");
  assert.equal(transitionTrader("quoted", "eligible"), "eligible");
  assert.equal(transitionTrader("eligible", "settled"), "settled");
});

test("rejects skipping safety states", () => {
  assert.throws(() => transitionTrader("queued", "settled"));
});
