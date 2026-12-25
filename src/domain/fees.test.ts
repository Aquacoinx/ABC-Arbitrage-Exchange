import test from "node:test";
import assert from "node:assert/strict";
import { calculateCreatorFeeUsdG } from "./fees.js";
test("assigns 300 bps of eligible ABC trade notional to the project",()=>{assert.equal(calculateCreatorFeeUsdG({tradeId:"t1",notionalUsdG:100_000n,eligible:true}),3_000n);});
test("does not accrue creator fees on ineligible trades",()=>{assert.equal(calculateCreatorFeeUsdG({tradeId:"t2",notionalUsdG:100_000n,eligible:false}),0n);});
