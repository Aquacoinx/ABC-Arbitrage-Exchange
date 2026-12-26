/**
 * ABC-only, server-side identity for the PonsFamily Uniswap v4 market.
 * Pool IDs are bytes32 identifiers, never contract addresses.
 */
export const ABC_PONS_V4_MARKET = Object.freeze({
  chainId: 4663,
  rpcUrl: process.env.ABC_ROBINHOOD_RPC_URL ?? "",
  tokenAddress: "0x31f557aaa9d3190501f7e55b8c6638e02dbd7fa2",
  quoteAssetAddress: "0x5fc5360d0400a0fd4f2af552add042d716f1d168",
  centralWallet: "0x7d2fdbd9d99287c866f97fa161469ce828f52dfa",
  poolId: "0xd37ed2da511a5254d49980ffc7ed2337b02e6bb5a79588d4838cd1a05fb3361a",
  poolManagerAddress: "0x8366a39cc670b4001a1121b8f6a443a643e40951",
  stateViewAddress: "0xf3334192d15450cdd385c8b70e03f9a6bd9e673b",
  quoterAddress: "0x8dc178efb8111bb0973dd9d722ebeff267c98f94",
  hookAddress: "0xb496109611aafb4f4b3792fff19f7bc80e5d65cc",
  currency0: "0x31f557aaa9d3190501f7e55b8c6638e02dbd7fa2",
  currency1: "0x5fc5360d0400a0fd4f2af552add042d716f1d168",
  fee: 0,
  tickSpacing: 200,
  hookData: "0x",
  expectedTokenDecimals: 18,
  expectedQuoteDecimals: 6,
  slippageBps: 100n,
});
