const ADDRESS = /^0x[0-9a-f]{40}$/i;
const CHAIN_ID = 4663;
const DELEGATION_PREFIX = "0xef0100";

export function getMetaMaskInjectedProvider(root = globalThis) {
  const injected = root?.ethereum;
  if (Array.isArray(injected?.providers)) {
    return injected.providers.find((provider) => provider?.isMetaMask === true) ?? null;
  }
  return injected?.isMetaMask === true ? injected : null;
}

/**
 * Explicitly asks MetaMask to share accounts with this diagnostic origin.
 * This is a wallet-permission prompt only: no signing or transaction methods.
 */
export async function connectMetaMaskReadOnly(input = {}) {
  const provider = input.provider ?? getMetaMaskInjectedProvider(input.root);
  if (!provider || typeof provider.request !== "function") {
    return { connected: false, accounts: [], error: "MetaMask injected provider was not found." };
  }
  const accounts = await provider.request({ method: "eth_requestAccounts" });
  if (!Array.isArray(accounts) || accounts.some((account) => typeof account !== "string" || !ADDRESS.test(account))) {
    throw new Error("MetaMask returned an invalid eth_requestAccounts response");
  }
  return { connected: accounts.length > 0, accounts, provider };
}

function normalizeChainId(value) {
  if (typeof value !== "string" || !/^0x[0-9a-f]+$/i.test(value)) {
    throw new Error("MetaMask returned an invalid eth_chainId value");
  }
  const chainId = Number(BigInt(value));
  if (!Number.isSafeInteger(chainId)) throw new Error("Wallet chain ID is outside the safe integer range");
  return chainId;
}

function normalizeAccounts(value) {
  if (!Array.isArray(value)) throw new Error("MetaMask returned an invalid eth_accounts response");
  return value.filter((account) => typeof account === "string" && ADDRESS.test(account));
}

/**
 * Performs read-only EIP-1193 calls only. It never requests account access,
 * changes networks, signs, submits, or broadcasts transactions.
 */
export async function runMetaMaskReadOnlyDiagnostic(input = {}) {
  const provider = input.provider ?? getMetaMaskInjectedProvider(input.root);
  const expectedAccount = String(input.expectedAccount ?? "").toLowerCase();
  if (!provider || typeof provider.request !== "function") {
    return {
      providerFound: false,
      isMetaMask: false,
      chainId: null,
      chainMatches: false,
      accounts: [],
      expectedAccountMatches: false,
      delegationTarget: null,
      accountCodeStatus: "NOT_CHECKED",
      signingCapability: "NOT_PROBED",
      broadcastAttempted: false,
      error: "MetaMask injected provider was not found. Open this page inside MetaMask mobile browser.",
    };
  }

  const [chainRaw, accountsRaw, networkVersionRaw] = await Promise.all([
    provider.request({ method: "eth_chainId" }),
    provider.request({ method: "eth_accounts" }),
    provider.request({ method: "net_version" }).catch(() => null),
  ]);
  const chainId = normalizeChainId(chainRaw);
  const accounts = normalizeAccounts(accountsRaw);
  const selectedAccount = accounts[0] ?? null;
  const expectedAccountMatches = ADDRESS.test(expectedAccount) &&
    accounts.some((account) => account.toLowerCase() === expectedAccount);

  let accountCode = null;
  let accountCodeStatus = "NOT_CHECKED";
  let delegationTarget = null;
  const accountToInspect = ADDRESS.test(expectedAccount)
    ? (expectedAccountMatches ? expectedAccount : null)
    : selectedAccount;
  if (chainId === CHAIN_ID && accountToInspect) {
    try {
      const code = await provider.request({
        method: "eth_getCode",
        params: [accountToInspect, "latest"],
      });
      if (typeof code !== "string" || !/^0x(?:[0-9a-f]{2})*$/i.test(code)) {
        accountCodeStatus = "INVALID_RESPONSE";
      } else {
        accountCode = code.toLowerCase();
        if (accountCode.startsWith(DELEGATION_PREFIX) && accountCode.length === 2 + 6 + 40) {
          delegationTarget = "0x" + accountCode.slice(8);
          accountCodeStatus = "EIP7702_DELEGATED";
        } else if (accountCode === "0x") {
          accountCodeStatus = "EOA_NOT_DELEGATED";
        } else {
          accountCodeStatus = "CONTRACT_CODE_PRESENT";
        }
      }
    } catch {
      accountCodeStatus = "READ_UNAVAILABLE";
    }
  }

  return {
    providerFound: true,
    isMetaMask: provider.isMetaMask === true,
    chainId,
    chainMatches: chainId === CHAIN_ID,
    networkVersion: networkVersionRaw === null ? null : String(networkVersionRaw),
    accounts,
    selectedAccount,
    expectedAccountMatches,
    delegationTarget,
    accountCodeStatus,
    signingCapability: "NOT_PROBED",
    signingCapabilityNote: "EIP-7702 signing cannot be established by a read-only EIP-1193 request. A signing test requires a separate explicit wallet confirmation.",
    broadcastAttempted: false,
    readMethods: ["eth_chainId", "eth_accounts", "net_version", ...(accountCodeStatus === "NOT_CHECKED" ? [] : ["eth_getCode"])],
    accountCode,
  };
}
