import { timingSafeEqual } from "node:crypto";
import type { SqlPool } from "./quote-issuer.js";
import { retryUnaccruedReferralRewards } from "./referral-accounting.js";

function authorized(request: Request, secret: string | null): boolean {
  if (!secret) return false;
  const supplied = request.headers.get("authorization") ?? "";
  const expected = "Bearer " + secret;
  const a = Buffer.from(supplied);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Secret-protected scheduled retry; this only writes referral accounting rows. */
export function createReferralAccrualRetryHandler(pool: SqlPool, secret: string | null) {
  return async (request: Request): Promise<Response> => {
    // Vercel Cron invokes scheduled functions with GET; POST remains available for controlled manual retries.
    if (request.method !== "GET" && request.method !== "POST") {
      return new Response(JSON.stringify({ error: "METHOD_NOT_ALLOWED" }), {
        status: 405, headers: { "content-type": "application/json", allow: "GET, POST", "cache-control": "no-store" },
      });
    }
    if (!authorized(request, secret)) {
      return new Response(JSON.stringify({ error: "UNAUTHORIZED" }), {
        status: 401, headers: { "content-type": "application/json", "cache-control": "no-store" },
      });
    }
    try {
      const result = await retryUnaccruedReferralRewards(pool, 100);
      return new Response(JSON.stringify({ status: "REFERRAL_ACCRUAL_RETRY", ...result }), {
        status: 200, headers: { "content-type": "application/json", "cache-control": "no-store" },
      });
    } catch {
      return new Response(JSON.stringify({ error: "REFERRAL_ACCRUAL_RETRY_FAILED" }), {
        status: 503, headers: { "content-type": "application/json", "cache-control": "no-store" },
      });
    }
  };
}
