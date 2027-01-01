import { timingSafeEqual } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { runAbcVaultDeploymentPreflight } from "../../src/application/abc-vault-deployment-preflight.js";
import type { Address } from "viem";

function reply(res: ServerResponse, status: number, body: Record<string, unknown>) {
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store, no-cache, must-revalidate",
    "pragma": "no-cache",
    "x-content-type-options": "nosniff",
  });
  res.end(JSON.stringify(body));
}

function equalSecret(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

/** Temporary, bearer-protected, read-only signer preflight. Remove after one verification. */
export default async function handler(req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (req.method !== "POST") {
    reply(res, 405, { error: "METHOD_NOT_ALLOWED" });
    return;
  }

  const expected = process.env.ABC_VAULT_PREFLIGHT_TOKEN ?? "";
  const header = req.headers.authorization;
  const supplied = typeof header === "string" ? /^Bearer (.+)$/i.exec(header)?.[1] ?? "" : "";
  if (!expected || !supplied || !equalSecret(supplied, expected)) {
    reply(res, 401, { error: "UNAUTHORIZED" });
    return;
  }

  try {
    const result = runAbcVaultDeploymentPreflight({
      policyPrivateKey: process.env.ABC_PAYOUT_POLICY_PRIVATE_KEY ?? "",
      executorPrivateKey: process.env.ABC_PAYOUT_EXECUTOR_PRIVATE_KEY ?? "",
      policyAddress: (process.env.ABC_PAYOUT_POLICY_SIGNER_ADDRESS ?? "") as Address,
      executorAddress: (process.env.ABC_PAYOUT_EXECUTOR_ADDRESS ?? "") as Address,
      ownerAddress: (process.env.ABC_EXECUTION_TREASURY_WALLET ?? "") as Address,
      chainId: Number(process.env.ABC_PAYOUT_CHAIN_ID),
      usdgTokenAddress: (process.env.ABC_PAYOUT_USDG_TOKEN_ADDRESS ?? "") as Address,
      vaultAddress: process.env.ABC_PAYOUT_VAULT_ADDRESS || "PENDING",
    });

    reply(res, 200, {
      status: result.status,
      chainId: result.chainId,
      ownerAddress: result.ownerAddress,
      usdgTokenAddress: result.usdgTokenAddress,
      policySignerAddress: result.policySignerAddress,
      executorAddress: result.executorAddress,
      maxPayoutAmount: result.maxPayoutAmount.toString(),
      vaultAddress: result.vaultAddress,
      deploymentPrepared: result.deploymentPrepared,
      signingPerformed: false,
      transactionBroadcast: false,
      liveExecutionEnabled: false,
    });
  } catch {
    // Never return or log secret material or raw configuration values.
    reply(res, 422, { status: "PREFLIGHT_FAILED", signingPerformed: false, transactionBroadcast: false, liveExecutionEnabled: false });
  }
}
