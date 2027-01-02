import { randomBytes } from "node:crypto";
import type { SqlPool } from "./quote-issuer.js";
import type { AccessTokenVerifier } from "./participant-api.js";
import { requestReferralWithdrawal } from "./referral-accounting.js";

const MINIMUM = 10_000_000n;
function json(status: number, body: Record<string, unknown>): Response {
  return new Response(JSON.stringify(body), { status, headers: {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "private, no-store", vary: "authorization",
  }});
}

/** Authenticated referral summary and withdrawal-request endpoint. No transfer is initiated. */
export function createParticipantReferralHandler(
  pool: SqlPool, verifyAccessToken: AccessTokenVerifier, enabled: boolean,
  verifyOperationsLiquidity: () => Promise<boolean> = async () => false,
) {
  return async (request: Request): Promise<Response> => {
    if (!enabled) return json(503, { error: "REFERRALS_NOT_ENABLED" });
    if (request.method !== "GET" && request.method !== "POST") return json(405, { error: "METHOD_NOT_ALLOWED" });
    const match = /^Bearer ([^\s]+)$/i.exec(request.headers.get("authorization") ?? "");
    if (!match) return json(401, { error: "AUTHENTICATION_REQUIRED" });
    const identity = await verifyAccessToken(match[1]!);
    if (!identity) return json(401, { error: "INVALID_SESSION" });
    const client = await pool.connect();
    let traderId: string | undefined;
    try {
      await client.query("BEGIN");
      const owner = await client.query<{ id: string; referral_code: string | null }>(
        "SELECT id,referral_code FROM abc_private.traders WHERE auth_user_id=$1 AND status='ACTIVE' FOR UPDATE",
        [identity.id],
      );
      traderId = owner.rows[0]?.id;
      if (traderId && !owner.rows[0]!.referral_code) {
        let allocated = false;
        for (let attempt = 0; attempt < 5 && !allocated; attempt += 1) {
          await client.query("SAVEPOINT referral_summary_code");
          try {
            const code = randomBytes(8).toString("hex").toUpperCase();
            const saved = await client.query(
              "UPDATE abc_private.traders SET referral_code=$2,updated_at=clock_timestamp() WHERE id=$1 AND referral_code IS NULL",
              [traderId, code],
            );
            allocated = saved.rowCount === 1;
            await client.query("RELEASE SAVEPOINT referral_summary_code");
          } catch (error) {
            await client.query("ROLLBACK TO SAVEPOINT referral_summary_code");
            await client.query("RELEASE SAVEPOINT referral_summary_code");
            if ((error as { code?: string }).code !== "23505" || attempt === 4) throw error;
          }
        }
        if (!allocated) {
          const check = await client.query<{ referral_code: string | null }>(
            "SELECT referral_code FROM abc_private.traders WHERE id=$1", [traderId],
          );
          if (!check.rows[0]?.referral_code) throw new Error("Could not allocate referral code");
        }
      }
      await client.query("COMMIT");
    } catch (error) {
      try { await client.query("ROLLBACK"); } catch { /* preserve original failure */ }
      throw error;
    } finally { client.release(); }
    if (!traderId) return json(403, { error: "PARTICIPANT_PROFILE_NOT_PROVISIONED" });

    if (request.method === "POST") {
      const key = request.headers.get("idempotency-key") ?? "";
      if (!key.trim() || key.length > 200) return json(400, { error: "VALID_IDEMPOTENCY_KEY_REQUIRED" });
      try {
        let liquid = false;
        try { liquid = await verifyOperationsLiquidity(); } catch { liquid = false; }
        if (!liquid) return json(409, { error: "OPERATIONS_LIQUIDITY_NOT_VERIFIED" });
        const result = await requestReferralWithdrawal(pool, traderId, key);
        return json(200, {
          requested: true, withdrawalId: result.withdrawalId,
          amountUsdGAtomic: result.amountUsdGAtomic.toString(), status: result.status,
          transferInitiated: false,
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : "";
        if (message === "MINIMUM_REFERRAL_WITHDRAWAL_NOT_REACHED") return json(409, { error: message });
        return json(400, { error: "REFERRAL_WITHDRAWAL_REQUEST_REJECTED" });
      }
    }

    const read = await pool.connect();
    try {
      const result = await read.query<{
        referral_code: string | null; referred_count: string; eligible_count: string;
        accrued: string; balance: string; latest_status: string | null; latest_amount: string | null;
        operations_sufficient: boolean;
      }>(
        `SELECT t.referral_code,
          (SELECT count(*)::text FROM abc_private.traders r WHERE r.referred_by_trader_id=t.id) AS referred_count,
          (SELECT count(DISTINCT rr.referred_trader_id)::text FROM abc_private.referral_rewards rr WHERE rr.referrer_trader_id=t.id) AS eligible_count,
          (SELECT COALESCE(sum(rr.reward_usdg_atomic),0)::text FROM abc_private.referral_rewards rr WHERE rr.referrer_trader_id=t.id) AS accrued,
          (SELECT COALESCE(sum(l.delta_usdg_atomic),0)::text FROM abc_private.referral_ledger l WHERE l.referrer_trader_id=t.id) AS balance,
          (SELECT w.status FROM abc_private.referral_withdrawals w WHERE w.referrer_trader_id=t.id ORDER BY w.requested_at DESC LIMIT 1) AS latest_status,
          (SELECT w.amount_usdg_atomic::text FROM abc_private.referral_withdrawals w WHERE w.referrer_trader_id=t.id ORDER BY w.requested_at DESC LIMIT 1) AS latest_amount,
          (SELECT operations_retained_usdg >= COALESCE((SELECT sum(l.delta_usdg_atomic) FROM abc_private.referral_ledger l WHERE l.referrer_trader_id=t.id),0)
             FROM abc_private.treasury_state WHERE singleton=true) AS operations_sufficient
         FROM abc_private.traders t WHERE t.id=$1 AND t.status='ACTIVE'`,
        [traderId],
      );
      const row = result.rows[0];
      if (!row) return json(403, { error: "PARTICIPANT_PROFILE_NOT_PROVISIONED" });
      const balance = BigInt(row.balance);
      const code = row.referral_code;
      let liveLiquidity = false;
      try { liveLiquidity = await verifyOperationsLiquidity(); } catch { liveLiquidity = false; }
      return json(200, {
        referralCode: code,
        referralPath: code ? "/?ref=" + encodeURIComponent(code) : null,
        referredParticipants: Number(row.referred_count),
        eligibleReferrals: Number(row.eligible_count),
        accruedUsdGAtomic: row.accrued,
        pendingBalanceUsdGAtomic: balance.toString(),
        minimumWithdrawalUsdGAtomic: MINIMUM.toString(),
        withdrawalEligible: balance >= MINIMUM && row.operations_sufficient === true && liveLiquidity,
        operationsFundsSufficient: row.operations_sufficient === true && liveLiquidity,
        latestWithdrawal: row.latest_status ? {
          status: row.latest_status, amountUsdGAtomic: row.latest_amount,
        } : null,
      });
    } catch {
      return json(503, { error: "REFERRAL_SUMMARY_TEMPORARILY_UNAVAILABLE" });
    } finally { read.release(); }
  };
}
