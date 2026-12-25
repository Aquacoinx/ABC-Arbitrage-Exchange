import { validateMarketEvidence, type MarketEvidence, type MarketPolicy } from "../domain/market.js";

export interface PonsMarketConfiguration {
  chainId: number;
  protocolVersion: string;
  poolType: string;
  tokenAddress: string;
  poolAddress: string;
  quoteAssetAddress: string;
  tokenDecimals: number;
  quoteAssetDecimals: number;
  /** Provider-specific, operator-supplied hook/router/factory/ABI metadata; intentionally opaque here. */
  contractConfiguration: Readonly<Record<string, unknown>>;
}

export interface ConfiguredMarketEvidence extends MarketEvidence {
  chainId: number;
  protocolVersion: string;
  quoteAssetAddress: string;
}

export interface ReadOnlyPonsMarketProvider {
  readExecutableEvidence(
    configuration: Readonly<PonsMarketConfiguration>,
    inputUsdGAtomic: bigint,
  ): Promise<ConfiguredMarketEvidence>;
}

export type MarketReadResult =
  | { ok: true; evidence: ConfiguredMarketEvidence }
  | { ok: false; reason: string };

/** Reads only operator-supplied deployment metadata. No chain, pool, hook, ABI or decimal defaults are inferred. */
export function loadPonsMarketConfiguration(
  environment: Readonly<Record<string, string | undefined>>,
): PonsMarketConfiguration | null {
  const chainId = environment.ABC_PONS_CHAIN_ID?.trim();
  const tokenDecimals = environment.ABC_TOKEN_DECIMALS?.trim();
  const quoteAssetDecimals = environment.ABC_USDG_DECIMALS?.trim();
  const contractConfigurationJson = environment.ABC_PONS_CONTRACT_CONFIGURATION_JSON?.trim();
  const required = [
    environment.ABC_PONS_PROTOCOL_VERSION,
    environment.ABC_PONS_POOL_TYPE,
    environment.ABC_TOKEN_ADDRESS,
    environment.ABC_PONS_POOL_ADDRESS,
    environment.ABC_USDG_TOKEN_ADDRESS,
    chainId,
    tokenDecimals,
    quoteAssetDecimals,
    contractConfigurationJson,
  ];
  if (required.some((value) => !value?.trim())) return null;
  if (![chainId, tokenDecimals, quoteAssetDecimals].every((value) => /^\d+$/.test(value!))) return null;
  const parsedChainId = Number(chainId);
  const parsedTokenDecimals = Number(tokenDecimals);
  const parsedQuoteDecimals = Number(quoteAssetDecimals);
  if (!Number.isSafeInteger(parsedChainId) || !Number.isInteger(parsedTokenDecimals) ||
      !Number.isInteger(parsedQuoteDecimals)) return null;
  let contractConfiguration: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(contractConfigurationJson!);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed) || Object.keys(parsed).length === 0) return null;
    contractConfiguration = parsed as Record<string, unknown>;
  } catch { return null; }
  return {
    chainId: parsedChainId,
    protocolVersion: environment.ABC_PONS_PROTOCOL_VERSION!.trim(),
    poolType: environment.ABC_PONS_POOL_TYPE!.trim(),
    tokenAddress: environment.ABC_TOKEN_ADDRESS!.trim(),
    poolAddress: environment.ABC_PONS_POOL_ADDRESS!.trim(),
    quoteAssetAddress: environment.ABC_USDG_TOKEN_ADDRESS!.trim(),
    tokenDecimals: parsedTokenDecimals,
    quoteAssetDecimals: parsedQuoteDecimals,
    contractConfiguration,
  };
}

const EVM_ADDRESS = /^0x[0-9a-fA-F]{40}$/;

function validateConfiguration(configuration: PonsMarketConfiguration | null | undefined): string | null {
  if (!configuration) return "ABC Pons market configuration is missing";
  if (!Number.isSafeInteger(configuration.chainId) || configuration.chainId <= 0) {
    return "Pons market chain ID is missing or invalid";
  }
  if (!configuration.protocolVersion.trim() || !configuration.poolType.trim()) {
    return "Pons protocol version and pool type must be explicitly configured";
  }
  if (!EVM_ADDRESS.test(configuration.tokenAddress) ||
      !EVM_ADDRESS.test(configuration.poolAddress) ||
      !EVM_ADDRESS.test(configuration.quoteAssetAddress)) {
    return "ABC token, pool and USDG quote-asset addresses must be explicitly configured EVM addresses";
  }
  if (!configuration.contractConfiguration || typeof configuration.contractConfiguration !== "object" ||
      Array.isArray(configuration.contractConfiguration) || Object.keys(configuration.contractConfiguration).length === 0) {
    return "Pons provider-specific contract configuration must be supplied explicitly";
  }
  if (!Number.isInteger(configuration.tokenDecimals) || configuration.tokenDecimals < 0 || configuration.tokenDecimals > 255 ||
      !Number.isInteger(configuration.quoteAssetDecimals) || configuration.quoteAssetDecimals < 0 || configuration.quoteAssetDecimals > 255) {
    return "Token and quote-asset decimals must be explicitly configured integers from 0 to 255";
  }
  return null;
}

/**
 * Provider-independent, read-only gate for a Pons market adapter.
 * The provider must obtain executable-size evidence from the configured
 * deployed contracts. This module deliberately contains no guessed ABI,
 * factory, router, pool type, token address, quote-asset address or decimals.
 */
export async function readValidatedPonsMarketEvidence(
  provider: ReadOnlyPonsMarketProvider | null | undefined,
  configuration: PonsMarketConfiguration | null | undefined,
  inputUsdGAtomic: bigint,
  policy: MarketPolicy,
  now: number,
): Promise<MarketReadResult> {
  const configurationError = validateConfiguration(configuration);
  if (configurationError) return { ok: false, reason: configurationError };
  if (!provider) return { ok: false, reason: "Read-only Pons provider is not implemented or configured" };
  if (inputUsdGAtomic <= 0n) return { ok: false, reason: "Requested USDG input must be positive" };
  if (!Number.isSafeInteger(now) || now < 0) return { ok: false, reason: "Market validation clock is invalid" };

  try {
    const evidence = await provider.readExecutableEvidence(configuration!, inputUsdGAtomic);
    if (evidence.chainId !== configuration!.chainId ||
        evidence.protocolVersion !== configuration!.protocolVersion ||
        evidence.tokenAddress?.toLowerCase() !== configuration!.tokenAddress.toLowerCase() ||
        evidence.poolAddress?.toLowerCase() !== configuration!.poolAddress.toLowerCase() ||
        evidence.quoteAssetAddress.toLowerCase() !== configuration!.quoteAssetAddress.toLowerCase()) {
      return { ok: false, reason: "Provider evidence does not match the configured ABC market identity" };
    }
    if (evidence.inputUsdG !== inputUsdGAtomic) {
      return { ok: false, reason: "Provider quote does not match the requested executable USDG size" };
    }
    const decision = validateMarketEvidence(evidence, policy, now);
    if (!decision.accepted) return { ok: false, reason: decision.reason };
    return { ok: true, evidence };
  } catch {
    return { ok: false, reason: "Read-only Pons market evidence could not be retrieved; quote issuance is blocked" };
  }
}
