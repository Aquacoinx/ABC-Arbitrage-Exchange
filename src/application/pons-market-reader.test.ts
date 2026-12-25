import test from "node:test";
import assert from "node:assert/strict";
import {
  loadPonsMarketConfiguration,
  readValidatedPonsMarketEvidence,
  type ConfiguredMarketEvidence,
  type PonsMarketConfiguration,
  type ReadOnlyPonsMarketProvider,
} from "./pons-market-reader.js";

const configuration: PonsMarketConfiguration = {
  chainId: 4663,
  protocolVersion: "explicit-test-version",
  poolType: "explicit-test-pool-type",
  tokenAddress: "0x0000000000000000000000000000000000000001",
  poolAddress: "0x0000000000000000000000000000000000000002",
  quoteAssetAddress: "0x0000000000000000000000000000000000000003",
  tokenDecimals: 18,
  quoteAssetDecimals: 6,
  contractConfiguration: { fixtureManifest: "synthetic-only" },
};

const evidence: ConfiguredMarketEvidence = {
  chainId: configuration.chainId,
  protocolVersion: configuration.protocolVersion,
  tokenAddress: configuration.tokenAddress,
  poolAddress: configuration.poolAddress,
  quoteAssetAddress: configuration.quoteAssetAddress,
  observedAt: 1_000,
  quoteExpiresAt: 5_000,
  inputUsdG: 100n,
  expectedOutputAtomic: 1_000n,
  minimumOutputAtomic: 990n,
  priceImpactBps: 50n,
  availableDepthUsdG: 1_000n,
  poolIdentityVerified: true,
  quoteSource: "PONS_FAMILY",
};

const policy = {
  maxAgeMs: 2_000,
  maxPriceImpactBps: 100n,
  minimumDepthMultipleBps: 10_000n,
};

function providerFor(result: ConfiguredMarketEvidence = evidence): ReadOnlyPonsMarketProvider {
  return { readExecutableEvidence: async () => result };
}

test("blocks when market configuration is absent or incomplete", async () => {
  assert.equal((await readValidatedPonsMarketEvidence(providerFor(), null, 100n, policy, 2_000)).ok, false);
  assert.equal((await readValidatedPonsMarketEvidence(providerFor(), {
    ...configuration, quoteAssetAddress: "",
  }, 100n, policy, 2_000)).ok, false);
});

test("requires explicit provider and positive requested size", async () => {
  assert.equal((await readValidatedPonsMarketEvidence(null, configuration, 100n, policy, 2_000)).ok, false);
  assert.equal((await readValidatedPonsMarketEvidence(providerFor(), configuration, 0n, policy, 2_000)).ok, false);
});

test("accepts evidence only when every configured market identity matches", async () => {
  const result = await readValidatedPonsMarketEvidence(providerFor(), configuration, 100n, policy, 2_000);
  assert.equal(result.ok, true);
});

test("rejects wrong quote asset, chain, protocol version and executable size", async () => {
  for (const altered of [
    { ...evidence, quoteAssetAddress: "0x0000000000000000000000000000000000000004" },
    { ...evidence, chainId: 1 },
    { ...evidence, protocolVersion: "other-version" },
    { ...evidence, inputUsdG: 99n },
  ]) {
    const result = await readValidatedPonsMarketEvidence(providerFor(altered), configuration, 100n, policy, 2_000);
    assert.equal(result.ok, false);
  }
});

test("fails closed for stale evidence or provider failure", async () => {
  const stale = await readValidatedPonsMarketEvidence(providerFor({
    ...evidence, observedAt: 1,
  }), configuration, 100n, policy, 4_000);
  assert.equal(stale.ok, false);

  const broken: ReadOnlyPonsMarketProvider = {
    readExecutableEvidence: async () => { throw new Error("RPC unavailable"); },
  };
  const unavailable = await readValidatedPonsMarketEvidence(broken, configuration, 100n, policy, 2_000);
  assert.equal(unavailable.ok, false);
});

test("loads only complete operator-supplied Pons configuration and never invents defaults", () => {
  assert.equal(loadPonsMarketConfiguration({}), null);
  const loaded = loadPonsMarketConfiguration({
    ABC_PONS_CHAIN_ID: "4663",
    ABC_PONS_PROTOCOL_VERSION: "operator-confirmed-v3",
    ABC_PONS_POOL_TYPE: "operator-confirmed-hook-pool",
    ABC_TOKEN_ADDRESS: configuration.tokenAddress,
    ABC_PONS_POOL_ADDRESS: configuration.poolAddress,
    ABC_USDG_TOKEN_ADDRESS: configuration.quoteAssetAddress,
    ABC_TOKEN_DECIMALS: "18",
    ABC_USDG_DECIMALS: "6",
    ABC_PONS_CONTRACT_CONFIGURATION_JSON: JSON.stringify({ fixtureManifest: "synthetic-only" }),
  });
  assert.deepEqual(loaded, {
    ...configuration,
    protocolVersion: "operator-confirmed-v3",
    poolType: "operator-confirmed-hook-pool",
  });
  assert.equal(loadPonsMarketConfiguration({
    ABC_PONS_CHAIN_ID: "4663",
    ABC_PONS_PROTOCOL_VERSION: "v3",
    ABC_PONS_POOL_TYPE: "pool",
    ABC_TOKEN_ADDRESS: configuration.tokenAddress,
    ABC_PONS_POOL_ADDRESS: configuration.poolAddress,
    ABC_USDG_TOKEN_ADDRESS: configuration.quoteAssetAddress,
    ABC_TOKEN_DECIMALS: "18",
    ABC_USDG_DECIMALS: "not-a-decimal",
    ABC_PONS_CONTRACT_CONFIGURATION_JSON: JSON.stringify({ fixtureManifest: "synthetic-only" }),
  }), null);
});
