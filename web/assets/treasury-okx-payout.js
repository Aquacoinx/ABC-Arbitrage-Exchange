const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const ADDRESS = /^0x[0-9a-f]{40}$/i;
const TX_HASH = /^0x[0-9a-f]{64}$/i;
const CHAIN_ID_HEX = "0x1237";
const USDG_ADDRESS = "0x5fc5360d0400a0fd4f2af552add042d716f1d168";

function rpcQuantity(value) {
  return "0x" + BigInt(value).toString(16);
}

async function sha256Hex(value, cryptoApi) {
  const digest = await cryptoApi.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
}

/**
 * Treasury-only EIP-1193 EVM wallet payout adapter. It reserves exact transaction terms on
 * the server before opening the wallet confirmation and journals the hash
 * immediately after EVM wallet broadcasts. Ambiguous provider failures stay reserved.
 */
export function createTreasuryEvmPayoutAdapter(input) {
  const endpoint = input.endpoint ?? "/api/treasury/execution-journal";
  const request = input.request ?? fetch;
  const now = input.now ?? Date.now;
  const uuid = input.uuid ?? (() => crypto.randomUUID());
  const cryptoApi = input.crypto ?? crypto;
  const treasury = String(input.treasuryAddress ?? "").toLowerCase();
  const token = String(input.quoteAssetAddress ?? USDG_ADDRESS).toLowerCase();

  if (!ADDRESS.test(treasury) || token !== USDG_ADDRESS) {
    throw new Error("Invalid ABC treasury or USDG token configuration");
  }

  async function journal(payload) {
    const accessToken = await input.getAccessToken();
    if (!accessToken) throw new Error("A current central treasury wallet session is required");
    const response = await request(endpoint, {
      method: "POST",
      headers: {
        authorization: "Bearer " + accessToken,
        "content-type": "application/json"
      },
      body: JSON.stringify(payload),
      cache: "no-store"
    });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw new Error(typeof body.error === "string" ? body.error : "Treasury execution authorization failed");
    }
    return body;
  }

  return {
    async submit(inputQuote) {
      const provider = input.provider;
      if (!provider || typeof provider.request !== "function") {
        throw new Error("Connect the central EVM wallet treasury wallet first");
      }
      if (!UUID.test(String(inputQuote.quoteId ?? "")) ||
          !ADDRESS.test(String(inputQuote.participantWallet ?? ""))) {
        throw new Error("Pending quote or participant wallet identity is invalid");
      }
      const amount = BigInt(inputQuote.amountUsdGAtomic);
      if (amount <= 0n || amount > 105_000_000n) {
        throw new Error("Payout amount is outside the approved treasury execution cap");
      }

      const [accounts, chainId] = await Promise.all([
        provider.request({ method: "eth_accounts" }),
        provider.request({ method: "eth_chainId" })
      ]);
      const from = Array.isArray(accounts) && typeof accounts[0] === "string" ? accounts[0] : "";
      if (from.toLowerCase() !== treasury) {
        throw new Error("Connected EVM wallet account is not the configured central treasury wallet");
      }
      if (String(chainId).toLowerCase() !== CHAIN_ID_HEX) {
        throw new Error("Switch EVM wallet to Robinhood Chain (4663) before authorizing a payout");
      }

      const balanceOfData = "0x70a08231" + from.slice(2).toLowerCase().padStart(64, "0");
      const balanceRaw = await provider.request({
        method: "eth_call",
        params: [{ to: token, data: balanceOfData }, "latest"]
      });
      const treasuryUsdGBalance = BigInt(String(balanceRaw));
      if (treasuryUsdGBalance < amount) {
        throw new Error("Central treasury USDG balance does not cover this exact payout amount");
      }

      const recipient = String(inputQuote.participantWallet).toLowerCase();
      const data = "0xa9059cbb" + recipient.slice(2).padStart(64, "0") +
        amount.toString(16).padStart(64, "0");
      const [nonceRaw, gasPriceRaw, estimateRaw] = await Promise.all([
        provider.request({ method: "eth_getTransactionCount", params: [from, "pending"] }),
        provider.request({ method: "eth_gasPrice" }),
        provider.request({ method: "eth_estimateGas", params: [{ from, to: token, data, value: "0x0" }] })
      ]);
      const nonce = BigInt(String(nonceRaw));
      const maxFeePerGasWei = BigInt(String(gasPriceRaw));
      const gasLimit = (BigInt(String(estimateRaw)) * 120n + 99n) / 100n;
      if (gasLimit < 21_000n || gasLimit > 200_000n || maxFeePerGasWei <= 0n ||
          maxFeePerGasWei > 100_000_000_000n) {
        throw new Error("Live gas estimate is outside the approved treasury execution policy");
      }

      const expiresAtMs = now() + 45_000;
      const executionRequest = {
        chainId: 4663,
        to: token,
        data,
        valueWei: "0",
        gasLimit: gasLimit.toString(),
        maxFeePerGasWei: maxFeePerGasWei.toString(),
        nonce: nonce.toString(),
        amountUsdGAtomic: amount.toString(),
        expiresAtMs,
        idempotencyKey: "abc-payout:" + inputQuote.quoteId + ":" + uuid()
      };
      const canonical = [
        executionRequest.chainId, executionRequest.to.toLowerCase(), executionRequest.data.toLowerCase(),
        executionRequest.valueWei, executionRequest.gasLimit, executionRequest.maxFeePerGasWei,
        executionRequest.nonce, executionRequest.amountUsdGAtomic, executionRequest.expiresAtMs
      ].join(":");
      const requestHash = await sha256Hex(canonical, cryptoApi);
      const reservation = await journal({
        action: "reserve",
        idempotencyKey: executionRequest.idempotencyKey,
        requestHash,
        request: executionRequest
      });
      if (reservation.status !== "RESERVED") {
        throw new Error("Treasury execution request was not reserved");
      }

      let transactionHash;
      try {
        transactionHash = await provider.request({
          method: "eth_sendTransaction",
          params: [{
            from,
            to: token,
            data,
            value: "0x0",
            chainId: CHAIN_ID_HEX,
            nonce: rpcQuantity(nonce),
            gas: rpcQuantity(gasLimit),
            maxFeePerGas: rpcQuantity(maxFeePerGasWei)
          }]
        });
        if (typeof transactionHash !== "string" || !TX_HASH.test(transactionHash)) {
          throw new Error("EVM wallet returned no valid transaction hash; keep the reservation for reconciliation");
        }
      } catch (error) {
        const code = error && typeof error === "object" && "code" in error ? error.code : undefined;
        if (code === 4001) {
          await journal({
            action: "failed",
            idempotencyKey: executionRequest.idempotencyKey,
            reason: "EVM wallet explicit user rejection (EIP-1193 code 4001)"
          });
        }
        throw error;
      }

      try {
        await journal({
          action: "submitted",
          idempotencyKey: executionRequest.idempotencyKey,
          transactionHash
        });
      } catch {
        throw new Error("EVM wallet returned transaction " + transactionHash +
          " but journal confirmation failed. Do not resend; reconcile this hash.");
      }
      return { status: "SUBMITTED", transactionHash, idempotencyKey: executionRequest.idempotencyKey };
    }
  };
}

// Backwards-compatible alias for existing imports.
export const createTreasuryOkxPayoutAdapter = createTreasuryEvmPayoutAdapter;
