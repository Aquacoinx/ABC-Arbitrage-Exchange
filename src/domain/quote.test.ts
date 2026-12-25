import test from "node:test";
import assert from "node:assert/strict";
import { issueQuote } from "./quote.js";
import { emptyTreasury, recordVerifiedReceipt, allocate } from "./treasury.js";
test("issues an expiring quote only when USDG is reserved and return clears policy",()=>{const t=allocate(recordVerifiedReceipt(emptyTreasury(),100_000n),{buyback:70_000n,tradingFloat:10_000n,safety:10_000n,operations:10_000n});const r=issueQuote(t,{id:"q1",wallet:"w1",purchaseCostUsdG:10_000n,buybackProceedsUsdG:10_400n,executionCostsUsdG:50n,abcQuantityAtomic:1_000n,now:1000,ttlMs:30_000},{minimumNetReturnBps:200n,maximumNetReturnBps:500n,maximumQuoteTtlMs:60_000});assert.equal(r.quote.expiresAt,31_000);assert.equal(r.quote.netReturnBps,350n);assert.equal(r.treasury.reserves.committed,10_400n);});
test("refuses unfunded quotes",()=>{assert.throws(()=>issueQuote(emptyTreasury(),{id:"q2",wallet:"w1",purchaseCostUsdG:10n,buybackProceedsUsdG:10n,executionCostsUsdG:0n,abcQuantityAtomic:1n,now:1,ttlMs:10},{minimumNetReturnBps:0n,maximumNetReturnBps:1000n,maximumQuoteTtlMs:100}));});
