import test from "node:test";
import assert from "node:assert/strict";
import { allocate, availableBuybackUsdG, emptyTreasury, recordVerifiedReceipt, reserveBuyback } from "./treasury.js";
test("only verified creator-fee receipts fund the treasury",()=>{const t=recordVerifiedReceipt(emptyTreasury(),100_000n);assert.equal(t.totalCreatorFeesReceived,100_000n);assert.equal(t.reserves.buyback,100_000n);});
test("buyback reserve excludes committed obligations",()=>{const t=allocate(recordVerifiedReceipt(emptyTreasury(),100_000n),{buyback:70_000n,tradingFloat:10_000n,safety:10_000n,operations:10_000n});const r=reserveBuyback(t,20_000n);assert.equal(availableBuybackUsdG(r),50_000n);assert.throws(()=>reserveBuyback(r,60_000n));});
