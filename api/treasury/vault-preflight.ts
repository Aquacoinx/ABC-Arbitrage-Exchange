import type { IncomingMessage, ServerResponse } from "node:http";
import { timingSafeEqual } from "node:crypto";
import type { Address } from "viem";
import { runAbcVaultDeploymentPreflight } from "../../src/application/abc-vault-deployment-preflight.js";

/**
 * One-shot, read-only vault preparation check.
 * Authenticates with the existing Vercel CRON_SECRET and returns no signer
 * private-key material. It returns only configured public signer addresses.
 */
export default async function handler(req: IncomingMessage, res: ServerResponse): Promise<void> {
  res.setHeader("Cache-Control", "no-store, max-age=0");
  res.setHeader("Pragma", "no-cache");
  res.setHeader("Content-Type", "application/json; charset=utf-8");

  // Vercel Cron invokes with GET; POST is retained for an authenticated manual trigger.
  if (req.method !== "GET" && req.method !== "POST") {
    res.setHeader("Allow", "GET, POST");
    res.statusCode = 405;
    res.end(JSON.stringify({ status: "METHOD_NOT_ALLOWED" }));
    return;
  }

  const expected = process.env.CRON_SECRET || "";
  const authorization = req.headers.authorization || "";
  const supplied = authorization.startsWith("Bearer ") ? authorization.slice(7) : "";
  const expectedBytes = Buffer.from(expected);
  const suppliedBytes = Buffer.from(supplied);
  if (!expected || expectedBytes.length !== suppliedBytes.length ||
      !timingSafeEqual(expectedBytes, suppliedBytes)) {
    res.statusCode = 401;
    res.end(JSON.stringify({ status: "UNAUTHORIZED" }));
    return;
  }

  try {
    const policyPrivateKey = process.env.ABC_PAYOUT_POLICY_PRIVATE_KEY || "";
    const executorPrivateKey = process.env.ABC_PAYOUT_EXECUTOR_PRIVATE_KEY || "";
    if (!/^0x[0-9a-f]{64}$/i.test(policyPrivateKey) ||
        !/^0x[0-9a-f]{64}$/i.test(executorPrivateKey)) {
      throw new Error("Both dedicated payout signer private keys must be configured as 32-byte hex values");
    }

    const chainIdText = process.env.ABC_PAYOUT_CHAIN_ID || "";
    if (!/^\d+$/.test(chainIdText)) throw new Error("Payout chain ID must be configured as an integer");

    const result = runAbcVaultDeploymentPreflight({
      policyPrivateKey,
      executorPrivateKey,
      policyAddress: (process.env.ABC_PAYOUT_POLICY_SIGNER_ADDRESS || "") as Address,
      executorAddress: (process.env.ABC_PAYOUT_EXECUTOR_ADDRESS || "") as Address,
      ownerAddress: (process.env.ABC_EXECUTION_TREASURY_WALLET || "") as Address,
      chainId: Number(chainIdText),
      usdgTokenAddress: (process.env.ABC_PAYOUT_USDG_TOKEN_ADDRESS || "") as Address,
      vaultAddress: "PENDING", // This endpoint verifies signer configuration, not a deployed vault.
    });

    const response = {
      status: result.status,
      deploymentPrepared: !Boolean(process.env.ABC_PAYOUT_VAULT_ADDRESS),
      vaultConfigured: Boolean(process.env.ABC_PAYOUT_VAULT_ADDRESS),
      executorAddress: result.executorAddress,
      policySignerAddress: result.policySignerAddress,
      signingPerformed: false,
      transactionBroadcast: false,
      liveExecutionEnabled: false,
    };
    console.info("ABC_VAULT_PREFLIGHT_RESULT " + JSON.stringify(response));
    res.statusCode = 200;
    res.end(JSON.stringify(response));
  } catch (error) {
    const raw = error instanceof Error ? error.message : "Vault preflight configuration error";
    const safeMessage = raw.replace(/0x[0-9a-f]{40,64}/gi, "[REDACTED]");
    const response = {
      status: "PREFLIGHT_FAILED",
      error: safeMessage.slice(0, 240),
      signingPerformed: false,
      transactionBroadcast: false,
      liveExecutionEnabled: false,
    };
    console.warn("ABC_VAULT_PREFLIGHT_RESULT " + JSON.stringify(response));
    res.statusCode = 422;
    res.end(JSON.stringify(response));
  }
}
