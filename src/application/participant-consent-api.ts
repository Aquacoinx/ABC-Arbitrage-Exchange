import type { SqlPool } from "./quote-issuer.js";
import type { AccessTokenVerifier } from "./participant-api.js";

type ConsentConfig = { termsVersion: string; termsSha256: string; privacyVersion: string; privacySha256: string };
function config(): ConsentConfig | null {
  const termsVersion = process.env.ABC_TERMS_VERSION ?? "";
  const termsSha256 = process.env.ABC_TERMS_SHA256 ?? "";
  const privacyVersion = process.env.ABC_PRIVACY_VERSION ?? "";
  const privacySha256 = process.env.ABC_PRIVACY_SHA256 ?? "";
  // A hash proves document identity, not legal approval. Never accept a
  // review draft as participant consent, even if its hash is configured.
  if (process.env.ABC_PARTICIPANT_DOCUMENTS_LEGAL_APPROVED !== "true" ||
      /draft|review|pending/i.test(termsVersion) ||
      /draft|review|pending/i.test(privacyVersion) ||
      !/^[a-zA-Z0-9._-]{1,80}$/.test(termsVersion) ||
      !/^[a-f0-9]{64}$/i.test(termsSha256) ||
      !/^[a-zA-Z0-9._-]{1,80}$/.test(privacyVersion) ||
      !/^[a-f0-9]{64}$/i.test(privacySha256)) return null;
  return { termsVersion, termsSha256: termsSha256.toLowerCase(), privacyVersion, privacySha256: privacySha256.toLowerCase() };
}
function json(status: number, body: Record<string, unknown>): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "private, no-store", vary: "authorization" } });
}
async function userId(request: Request, verify: AccessTokenVerifier): Promise<string | null> {
  const token = /^Bearer\s+(.+)$/i.exec(request.headers.get("authorization") ?? "")?.[1];
  if (!token) return null;
  try { return (await verify(token))?.id ?? null; } catch { return null; }
}
export async function hasCurrentParticipantConsent(pool: SqlPool, request: Request, verify: AccessTokenVerifier): Promise<boolean> {
  const expected = config();
  if (!expected) return false;
  const id = await userId(request, verify);
  if (!id) return false;
  const client = await pool.connect();
  try {
    const result = await client.query(
      `SELECT 1 FROM abc_private.participant_consents
       WHERE auth_user_id=$1 AND terms_version=$2 AND terms_sha256=$3
         AND privacy_version=$4 AND privacy_sha256=$5 LIMIT 1`,
      [id, expected.termsVersion, expected.termsSha256, expected.privacyVersion, expected.privacySha256],
    );
    return result.rowCount === 1;
  } finally { client.release(); }
}
export function createParticipantConsentHandler(pool: SqlPool, verify: AccessTokenVerifier) {
  return async (request: Request): Promise<Response> => {
    const expected = config();
    if (!expected) return json(503, { error: "PARTICIPANT_DOCUMENTS_NOT_APPROVED_OR_CONFIGURED" });
    const id = await userId(request, verify);
    if (!id) return json(401, { error: "AUTHENTICATION_REQUIRED" });
    if (request.method === "GET") {
      const accepted = await hasCurrentParticipantConsent(pool, request, verify);
      return json(200, { accepted, termsVersion: expected.termsVersion, privacyVersion: expected.privacyVersion });
    }
    if (request.method !== "POST") return json(405, { error: "METHOD_NOT_ALLOWED" });
    let body: unknown;
    try { body = await request.json(); } catch { return json(400, { error: "INVALID_JSON" }); }
    if (!body || typeof body !== "object" || (body as Record<string, unknown>).accept !== true) {
      return json(400, { error: "AFFIRMATIVE_ACCEPTANCE_REQUIRED" });
    }
    const client = await pool.connect();
    try {
      await client.query(
        `INSERT INTO abc_private.participant_consents
         (auth_user_id, terms_version, terms_sha256, privacy_version, privacy_sha256, country_code, user_agent)
         VALUES ($1,$2,$3,$4,$5,$6,$7)
         ON CONFLICT (auth_user_id, terms_version, privacy_version) DO NOTHING`,
        [id, expected.termsVersion, expected.termsSha256, expected.privacyVersion, expected.privacySha256,
         (request.headers.get("x-vercel-ip-country") ?? "").toUpperCase().slice(0,2) || null,
         (request.headers.get("user-agent") ?? "").slice(0,500) || null],
      );
    } finally { client.release(); }
    return json(200, { accepted: true, termsVersion: expected.termsVersion, privacyVersion: expected.privacyVersion });
  };
}
