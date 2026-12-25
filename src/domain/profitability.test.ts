import test from "node:test";
import assert from "node:assert/strict";
import { evaluateOpportunity } from "./profitability.js";
test("calculates net USDG return after execution costs",()=>{const r=evaluateOpportunity({purchaseCostUsdG:10_000n,buybackProceedsUsdG:10_400n,executionCostsUsdG:50n,quoteExpiresAt:5_000},1_000,200n,500n);assert.equal(r.eligible,true);assert.equal(r.netReturnUsdG,350n);assert.equal(r.netReturnBps,350n);});
test("expired quotes fail closed",()=>{assert.equal(evaluateOpportunity({purchaseCostUsdG:10n,buybackProceedsUsdG:12n,executionCostsUsdG:0n,quoteExpiresAt:5},5,0n,10_000n).eligible,false);});
