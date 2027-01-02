import test from "node:test";
import assert from "node:assert/strict";
import { ABC_PONS_V4_MARKET as market } from "./abc-pons-v4-market.js";

test("dedicated market buyback wallet is pinned and separate from participant and payout treasury wallets", () => {
  assert.equal(market.marketBuybackWallet, "0x5ca7c5b4c8a6bb1b9944578cf754ade16dedf5d5");
  assert.match(market.marketBuybackWallet, /^0x[0-9a-f]{40}$/);
  assert.notEqual(market.marketBuybackWallet, market.centralWallet.toLowerCase());
  assert.notEqual(market.marketBuybackWallet, market.executionTreasuryWallet.toLowerCase());
  assert.notEqual(market.centralWallet.toLowerCase(), market.executionTreasuryWallet.toLowerCase());
});

test("market identity remains pinned to Robinhood Chain and the approved Pons pool", () => {
  assert.equal(market.chainId, 4663);
  assert.equal(market.tokenAddress, "0x31f557aaa9d3190501f7e55b8c6638e02dbd7fa2");
  assert.equal(market.quoteAssetAddress, "0x5fc5360d0400a0fd4f2af552add042d716f1d168");
  assert.equal(market.poolId, "0xd37ed2da511a5254d49980ffc7ed2337b02e6bb5a79588d4838cd1a05fb3361a");
});
