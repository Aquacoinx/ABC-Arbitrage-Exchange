import { timingSafeEqual } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { runAbcVaultDeploymentPreflight } from "../../src/application/abc-vault-deployment-preflight.js";
import type { Address } from "viem";

const required = (name: string): string => {
  const value = process.env[name]?.trim();
  if (!value) throw new Error("missing configuration");
  return value;
};

function authorized(req: IncomingMessage): boolean {
  const expected = process.env.ABC_VAULT_PREFLIGHT_ACCESS_TOKEN;
  const header = req.headers.authorization;
  if (!expected || expected.length < 32 || typeof header !== "string") return false;
  const supplied = header.startsWith("Bearer ") ? header.slice(7) : "";
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(supplied, "utf8");
  return a.length === b.length && timingSafeEqual(a, b);
}

export default async function handler(req: IncomingMessage, res: ServerResponse): Promise<void> {
  res.setHeader("Cache-Control", "no-store, max-age=0");
  res.setHeader("Pragma", "no-cache");
  res.setHeader("X-Content-Type-Options", "nosniff");

  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    res.statusCode = 405;
    res.end(JSON.stringify({ status: "METHOD_NOT_ALLOWED" }));
    return;
  }
  if (!authorized(req)) {
    res.statusCode = 401;
    res.end(JSON.stringify({ status: "UNAUTHORIZED" }));
    return;
  }

  try {
    const result = runAbcVaultDeploymentPreflight({
      policyPrivateKey: required("ABC_PAYOUT_POLICY_PRIVATE_KEY"),
      executorPrivateKey: required("ABC_PAYOUT_EXECUTOR_PRIVATE_KEY"),
      policyAddress: required("ABC_PAYOUT_POLICY_SIGNER_ADDRESS") as Address,
      executorAddress: required("ABC_PAYOUT_EXECUTOR_ADDRESS") as Address,
      ownerAddress: required("ABC_EXECUTION_TREASURY_WALLET") as Address,
      chainId: Number(required("ABC_PAYOUT_CHAIN_ID")),
      usdgTokenAddress: required("ABC_PAYOUT_USDG_TOKEN_ADDRESS") as Address,
      vaultAddress: process.env.ABC_PAYOUT_VAULT_ADDRESS || "PENDING",
    });

    res.statusCode = 200;
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.end(JSON.stringify({
      status: result.status,
      chainId: result.chainId,
      maxPayoutAmount: result.maxPayoutAmount.toString(),
      deploymentPrepared: result.deploymentPrepared,
      signingPerformed: false,
      transactionBroadcast: false,
      liveExecutionEnabled: false,
    }));
  } catch {
    res.statusCode = 422;
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.end(JSON.stringify({
      status: "PREFLIGHT_FAILED",
      signingPerformed: false,
      transactionBroadcast: false,
      liveExecutionEnabled: false,
    }));
  }
}
