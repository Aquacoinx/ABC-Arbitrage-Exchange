import { Pool } from "pg";
import { createHash } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { SUPABASE_ROOT_CA_PEM } from "../../src/application/supabase-root-ca.js";
import { createSupabaseParticipantIdentityVerifier } from "../../src/application/participant-registration-api.js";
import { createPostgresExecutionJournal } from "../../src/application/postgres-execution-journal.js";
import { ABC_PONS_V4_MARKET } from "../../src/application/abc-pons-v4-market.js";

let pool: Pool | undefined;
function getPool(): Pool {
  if (pool) return pool;
  const url = process.env.DATABASE_URL || process.env.POSTGRES_URL || process.env.POSTGRES_URL_NON_POOLING;
  if (!url) throw new Error("ABC database connection is not configured");
  const parsed = new URL(url);
  for (const key of ["sslmode", "sslrootcert", "sslcert", "sslkey", "sslpassword"]) parsed.searchParams.delete(key);
  pool = new Pool({ connectionString: parsed.toString(), ssl: { ca: SUPABASE_ROOT_CA_PEM, rejectUnauthorized: true }, max: 3, idleTimeoutMillis: 10_000, connectionTimeoutMillis: 5_000 });
  return pool;
}
function send(response: ServerResponse, status: number, body: Record<string, unknown>) {
  response.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "private, no-store", vary: "authorization" });
  response.end(JSON.stringify(body));
}
export default async function handler(request: IncomingMessage, response: ServerResponse) {
  if (request.method !== "POST") return send(response, 405, { error: "METHOD_NOT_ALLOWED" });
  const match = /^Bearer ([^\s]+)$/i.exec(request.headers.authorization ?? "");
  if (!match) return send(response, 401, { error: "AUTHENTICATION_REQUIRED" });
  const supabaseUrl = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey = process.env.SUPABASE_ANON_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!supabaseUrl || !anonKey) return send(response, 503, { error: "AUTH_CONFIGURATION_UNAVAILABLE" });
  const identity = await createSupabaseParticipantIdentityVerifier(supabaseUrl, anonKey)(match[1]!);
  if (!identity || identity.walletAddress.toLowerCase() !== ABC_PONS_V4_MARKET.centralWallet.toLowerCase()) {
    return send(response, 403, { error: "ABC_TREASURY_WALLET_REQUIRED" });
  }
  const chunks: Buffer[] = []; let size = 0;
  try {
    for await (const part of request) {
      const chunk = Buffer.isBuffer(part) ? part : Buffer.from(part); size += chunk.length;
      if (size > 4096) return send(response, 413, { error: "REQUEST_TOO_LARGE" });
      chunks.push(chunk);
    }
    const body: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (!body || typeof body !== "object" || Array.isArray(body)) return send(response, 400, { error: "INVALID_REQUEST" });
    const value = body as Record<string, unknown>;
    const key = typeof value.idempotencyKey === "string" ? value.idempotencyKey : "";
    const journal = createPostgresExecutionJournal(getPool());
    if (value.action === "reserve") {
      // Server-side kill switch: browser policy checks are never an authorization boundary.
      const executionEnabled = process.env.ABC_EXECUTION_ENABLED === "true";
      const signingEnabled = process.env.ABC_SIGNING_ENABLED === "true";
      const broadcastingEnabled = process.env.ABC_BROADCASTING_ENABLED === "true";
      const quoteEnabled = process.env.ABC_QUOTE_POLICY_ENABLED === "true";
      const emergencyPaused = process.env.ABC_EMERGENCY_PAUSED === "true";
      if (!executionEnabled || !signingEnabled || !broadcastingEnabled || !quoteEnabled || emergencyPaused) {
        return send(response, 423, { error: "ABC_EXECUTION_DISABLED" });
      }
      const hash = typeof value.requestHash === "string" ? value.requestHash : "";
      const request = value.request && typeof value.request === "object" && !Array.isArray(value.request)
        ? value.request as Record<string, unknown> : null;
      if (!request || request.idempotencyKey !== key || request.chainId !== 4663 ||
          typeof request.to !== "string" || !/^0x[0-9a-f]{40}$/i.test(request.to) ||
          typeof request.data !== "string" || !/^0x[0-9a-f]{8,}$/i.test(request.data) ||
          !["valueWei","gasLimit","maxFeePerGasWei","nonce","amountUsdGAtomic"].every((field) =>
            typeof request[field] === "string" && /^(0|[1-9][0-9]*)$/.test(request[field] as string)) ||
          typeof request.expiresAtMs !== "number" || !Number.isSafeInteger(request.expiresAtMs)) {
        return send(response, 400, { error: "INVALID_EXECUTION_REQUEST" });
      }
      const canonical = [
        request.chainId, request.to.toLowerCase(), request.data.toLowerCase(),
        request.valueWei, request.gasLimit, request.maxFeePerGasWei,
        request.nonce, request.amountUsdGAtomic, request.expiresAtMs,
      ].join(":");
      const expectedHash = createHash("sha256").update(canonical).digest("hex");
      if (!/^[0-9a-f]{64}$/.test(hash) || expectedHash !== hash) {
        return send(response, 400, { error: "EXECUTION_REQUEST_HASH_MISMATCH" });
      }
      const result = await journal.reserve(key, hash, {
        chainId: 4663, to: request.to, data: request.data,
        valueWei: BigInt(request.valueWei as string),
        gasLimit: BigInt(request.gasLimit as string),
        maxFeePerGasWei: BigInt(request.maxFeePerGasWei as string),
        nonce: BigInt(request.nonce as string),
        amountUsdGAtomic: BigInt(request.amountUsdGAtomic as string),
        expiresAtMs: request.expiresAtMs, idempotencyKey: key,
      });
      return send(response, 200, { status: result });
    }
    if (value.action === "submitted") {
      const hash = typeof value.transactionHash === "string" ? value.transactionHash : "";
      await journal.markSubmitted(key, hash);
      return send(response, 200, { status: "SUBMITTED" });
    }
    if (value.action === "failed") {
      const reason = typeof value.reason === "string" ? value.reason.slice(0, 2000) : "Wallet submission failed";
      await journal.markFailed(key, reason);
      return send(response, 200, { status: "FAILED" });
    }
    return send(response, 400, { error: "UNSUPPORTED_ACTION" });
  } catch (error) {
    const failure = error as { code?: unknown; name?: unknown };
    console.error("[abc-treasury-execution-journal] request-failed", { code: typeof failure?.code === "string" ? failure.code : "UNCLASSIFIED", name: typeof failure?.name === "string" ? failure.name : "Error" });
    return send(response, 503, { error: "EXECUTION_JOURNAL_UNAVAILABLE" });
  }
}