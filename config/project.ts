export const PROJECT = {
  name: "Arbitragecoin",
  symbol: "ABC",
  chain: "Robinhood Chain",
  launchpad: "PonsFamily",
  market: "ABC/USDG",
  creatorFeeBps: 300,
  creatorFeeSettlementAsset: "USDG",
  feeRecipient: "ABC_PROJECT",
  nbdNbbIntegration: false,
  mode: "PRE_LAUNCH",
  executionEnabled: false,
  tokenAddress: null,
  poolAddress: null,
  tokenDecimals: null,
} as const;

export const RETURN_TARGET_BPS = {
  minimum: 200,
  maximum: 500,
} as const;
