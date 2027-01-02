/**
 * ABC-only, server-side identity for the PonsFamily Uniswap v4 market.
 * Pool IDs are bytes32 identifiers, never contract addresses.
 */
export const ABC_PONS_V4_MARKET = Object.freeze({
  chainId: 4663,
  rpcUrl: process.env.ABC_ROBINHOOD_RPC_URL ?? "",
  tokenAddress: "0x31f557aaa9d3190501f7e55b8c6638e02dbd7fa2",
  // Successful ABC launch/mint transaction; funding scans begin at this receipt block.
  tokenLaunchTransactionHash: "0xf63f1ca93822146ae0602ab1ec4aac93d5573224a67b123379e128e0bc45e57b",
  quoteAssetAddress: "0x5fc5360d0400a0fd4f2af552add042d716f1d168",
  centralWallet: "0x7d2fdbd9d99287c866f97fa161469ce828f52dfa",
  // Approved ABC Treasury wallet: receives participant ABC and sends ABC returns.
  marketBuybackWallet: "0xdd9bf2400f154f5fe67ea0c553652beb53b478b1",
  // The central treasury is also the vault owner; ABC uses exactly two project wallets.
  treasuryOwnerWallet: "0x7d2fdbd9d99287c866f97fa161469ce828f52dfa",
  poolId: "0xd37ed2da511a5254d49980ffc7ed2337b02e6bb5a79588d4838cd1a05fb3361a",
  poolManagerAddress: "0x8366a39cc670b4001a1121b8f6a443a643e40951",
  stateViewAddress: "0xf3334192d15450cdd385c8b70e03f9a6bd9e673b",
  quoterAddress: "0x8dc178efb8111bb0973dd9d722ebeff267c98f94",
  hookAddress: "0xb496109611aafb4f4b3792fff19f7bc80e5d65cc",
  feeEscrowAddress: "0xbb7cfc31ce0f041d8c63c6a21d8c1076e29ee95c",
  universalRouterAddress: "0x204faca1764b154221e35c0d20abb3c525710498",
  permit2Address: "0x000000000022d473030f116ddee9f6b43ac78ba3",
  ethUsdFeedAddress: "0x78f3556b67e17df817d51ef5a990cdaF09e8d3a9",
  usdgUsdFeedAddress: "0x61b7e5650328764b076a108eff5fa7282a1b9ad2",
  expectedCreatorTaxBps: 200,
  expectedProtocolFeeShareBps: 3000,
  expectedBuybackBurnBps: 5000,
  expectedHookFeeBps: 100,
  expectedMaxInternalPriceImpactBps: 300,
  expectedBuybackEnabled: false,
  expectedBuybackVestingSeconds: 157680000,
  expectedCreatorFeeBps: 270,
  expectedProtocolFeeBps: 30,
  expectedTotalFeeBps: 300,
  currency0: "0x31f557aaa9d3190501f7e55b8c6638e02dbd7fa2",
  currency1: "0x5fc5360d0400a0fd4f2af552add042d716f1d168",
  fee: 0,
  tickSpacing: 200,
  hookData: "0x",
  expectedTokenDecimals: 18,
  expectedQuoteDecimals: 6,
  slippageBps: 100n,
});
