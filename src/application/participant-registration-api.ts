import { randomBytes } from "node:crypto";
import type { SqlPool } from "./quote-issuer.js";
import { enqueueQueueEntry, type PersistentQueueEntry } from "./queue-service.js";
import { isValidTradeWaitingPeriod } from "../domain/queue.js";
import { isAbcParticipantCountryRestricted, normalizeCountryCode } from "../domain/country-eligibility.js";

export interface VerifiedParticipantIdentity {
  id: string;
  walletAddress: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const ETH_ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const REFERRAL_CODE = /^[A-Z0-9]{8,16}$/;
function newReferralCode(): string { return randomBytes(8).toString("hex").toUpperCase(); }

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

/** Supabase Auth validates the bearer token; wallet identity is taken only from its verified Web3 identity. */
export function createSupabaseParticipantIdentityVerifier(
  supabaseUrl: string, anonKey: string, request: typeof fetch = fetch,
): (token: string) => Promise<VerifiedParticipantIdentity | null> {
  const base = supabaseUrl.replace(/\/+$/, "");
  if (!/^https:\/\//i.test(base) || !anonKey.trim()) {
    throw new Error("Supabase Auth URL and anon key are required");
  }
  return async (token) => {
    if (!token || token.length > 16_384) return null;
    try {
      const response = await request(base + "/auth/v1/user", {
        method: "GET",
        headers: { apikey: anonKey, authorization: "Bearer " + token },
        signal: AbortSignal.timeout(5_000),
      });
      if (!response.ok) return null;
      const user: unknown = await response.json();
      if (!isRecord(user) || typeof user.id !== "string" || !UUID.test(user.id) ||
          !Array.isArray(user.identities)) return null;
      const web3 = user.identities.filter((item) => isRecord(item) && item.provider === "web3");
      if (web3.length !== 1) return null;
      const identity = web3[0];
      if (!isRecord(identity) || !isRecord(identity.identity_data)) return null;
      const data = identity.identity_data;
      const chain = data.chain ?? (isRecord(data.custom_claims) ? data.custom_claims.chain : undefined);
      const address = data.address ?? (isRecord(data.custom_claims) ? data.custom_claims.address : undefined);
      if (chain !== "ethereum" || typeof address !== "string" || !ETH_ADDRESS.test(address)) return null;
      return { id: user.id, walletAddress: address.toLowerCase() };
    } catch {
      return null;
    }
  };
}

function json(status: number, body: Record<string, unknown>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "private, no-store",
      vary: "authorization",
    },
  });
}

interface TraderRow { id: string; wallet_address: string; status: string; auth_user_id: string | null; }
interface QueueRow {
  id: string; status: PersistentQueueEntry["status"]; waiting_period_ms: string;
  enqueued_at: Date; waiting_started_at: Date | null;
}

const ACTIVE = ["QUEUED", "WAITING", "ANALYSIS", "QUOTED"] as const;

/** Registers the authenticated Web3 participant and enrolls them through the existing queue service. */
export function createParticipantRegistrationHandler(
  pool: SqlPool,
  verifyIdentity: (token: string) => Promise<VerifiedParticipantIdentity | null>,
  referralsEnabled = false,
) {
  return async (request: Request): Promise<Response> => {
    if (request.method !== "POST") return json(405, { error: "METHOD_NOT_ALLOWED" });
    // Vercel supplies this edge-derived header; never trust a browser-supplied
    // country field in the request body for jurisdiction decisions.
    const countryCode = normalizeCountryCode(request.headers.get("x-vercel-ip-country"));
    if (isAbcParticipantCountryRestricted(countryCode)) {
      return json(403, { error: "PARTICIPANT_COUNTRY_RESTRICTED", countryCode });
    }
    const bearer = /^Bearer ([^\s]+)$/i.exec(request.headers.get("authorization") ?? "");
    if (!bearer) return json(401, { error: "AUTHENTICATION_REQUIRED" });
    const identity = await verifyIdentity(bearer[1]!);
    if (!identity || !UUID.test(identity.id) || !ETH_ADDRESS.test(identity.walletAddress)) {
      return json(401, { error: "INVALID_WEB3_SESSION" });
    }
    const key = request.headers.get("idempotency-key")?.trim() ?? "";
    if (!key || key.length > 200 || /[\r\n]/.test(key)) {
      return json(400, { error: "VALID_IDEMPOTENCY_KEY_REQUIRED" });
    }
    let body: unknown;
    try { body = await request.json(); } catch { return json(400, { error: "INVALID_JSON" }); }
    if (!isRecord(body) || !isValidTradeWaitingPeriod(body.waitingPeriodMs as number)) {
      return json(400, { error: "WAITING_PERIOD_MUST_BE_1_TO_24_HOURS" });
    }
    const suppliedReferralCode = typeof body.referralCode === "string" ? body.referralCode.trim().toUpperCase() : "";
    if (suppliedReferralCode && (!referralsEnabled || !REFERRAL_CODE.test(suppliedReferralCode))) {
      return json(400, { error: referralsEnabled ? "INVALID_REFERRAL_CODE" : "REFERRALS_NOT_ENABLED" });
    }
    let generatedReferralCode: string | null = null;
    let newlyCreatedTrader = false;

    const wallet = identity.walletAddress.toLowerCase();
    const client = await pool.connect();
    let open = false;
    let trader: TraderRow | undefined;
    try {
      await client.query("BEGIN ISOLATION LEVEL READ COMMITTED");
      open = true;
      // Serialize first-time registration attempts for the same Supabase user.
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [identity.id]);
      const byUser = await client.query<TraderRow>(
        "SELECT id, wallet_address, status, auth_user_id FROM abc_private.traders WHERE auth_user_id=$1 FOR UPDATE",
        [identity.id],
      );
      trader = byUser.rows[0];
      if (trader && trader.wallet_address !== wallet) {
        await client.query("ROLLBACK"); open = false;
        return json(409, { error: "AUTHENTICATED_ACCOUNT_ALREADY_LINKED_TO_ANOTHER_WALLET" });
      }
      if (!trader) {
        const inserted = await client.query<TraderRow>(
          "INSERT INTO abc_private.traders(wallet_address,auth_user_id) VALUES($1,$2) ON CONFLICT(wallet_address) DO NOTHING RETURNING id,wallet_address,status,auth_user_id",
          [wallet, identity.id],
        );
        trader = inserted.rows[0];
        newlyCreatedTrader = !!trader;
        if (!trader) {
          const byWallet = await client.query<TraderRow>(
            "SELECT id,wallet_address,status,auth_user_id FROM abc_private.traders WHERE wallet_address=$1 FOR UPDATE",
            [wallet],
          );
          trader = byWallet.rows[0];
          if (!trader || (trader.auth_user_id !== null && trader.auth_user_id !== identity.id)) {
            await client.query("ROLLBACK"); open = false;
            return json(409, { error: "WALLET_ALREADY_LINKED_TO_ANOTHER_ACCOUNT" });
          }
          if (trader.auth_user_id === null) {
            const linked = await client.query<TraderRow>(
              "UPDATE abc_private.traders SET auth_user_id=$2,updated_at=clock_timestamp() WHERE id=$1 AND auth_user_id IS NULL RETURNING id,wallet_address,status,auth_user_id",
              [trader.id, identity.id],
            );
            trader = linked.rows[0];
            if (!trader) throw new Error("Participant wallet link changed concurrently");
          }
        }
      }
      if (trader.status !== "ACTIVE") {
        await client.query("ROLLBACK"); open = false;
        return json(403, { error: "PARTICIPANT_ACCOUNT_NOT_ACTIVE" });
      }
      if (referralsEnabled) {
        for (let attempt = 0; attempt < 5; attempt += 1) {
          const code = newReferralCode();
          await client.query("SAVEPOINT referral_code_attempt");
          try {
            const saved = await client.query<{ referral_code: string }>(
              "UPDATE abc_private.traders SET referral_code=$2 WHERE id=$1 AND referral_code IS NULL RETURNING referral_code",
              [trader.id, code],
            );
            if (saved.rows[0]) {
              generatedReferralCode = saved.rows[0].referral_code;
              await client.query("RELEASE SAVEPOINT referral_code_attempt");
              break;
            }
            const existing = await client.query<{ referral_code: string | null }>(
              "SELECT referral_code FROM abc_private.traders WHERE id=$1", [trader.id],
            );
            if (existing.rows[0]?.referral_code) generatedReferralCode = existing.rows[0].referral_code;
            await client.query("RELEASE SAVEPOINT referral_code_attempt");
            if (generatedReferralCode) break;
          } catch (error) {
            await client.query("ROLLBACK TO SAVEPOINT referral_code_attempt");
            await client.query("RELEASE SAVEPOINT referral_code_attempt");
            if ((error as { code?: string }).code !== "23505" || attempt === 4) throw error;
          }
        }
        if (!generatedReferralCode) throw new Error("Could not allocate a unique referral code");
        if (suppliedReferralCode) {
          const referrer = await client.query<{ id: string }>(
            "SELECT id FROM abc_private.traders WHERE referral_code=$1 AND status='ACTIVE' FOR UPDATE",
            [suppliedReferralCode],
          );
          const referrerId = referrer.rows[0]?.id;
          if (!referrerId) {
            await client.query("ROLLBACK"); open = false;
            return json(400, { error: "REFERRAL_CODE_NOT_FOUND" });
          }
          if (referrerId === trader.id) {
            await client.query("ROLLBACK"); open = false;
            return json(400, { error: "SELF_REFERRAL_NOT_ALLOWED" });
          }
          if (newlyCreatedTrader) {
            await client.query(
              "UPDATE abc_private.traders SET referred_by_trader_id=$2,updated_at=clock_timestamp() WHERE id=$1 AND referred_by_trader_id IS NULL",
              [trader.id, referrerId],
            );
          } else {
            const attribution = await client.query<{ referred_by_trader_id: string | null }>(
              "SELECT referred_by_trader_id FROM abc_private.traders WHERE id=$1 FOR UPDATE",
              [trader.id],
            );
            if (attribution.rows[0]?.referred_by_trader_id !== referrerId) {
              await client.query("ROLLBACK"); open = false;
              return json(409, { error: "REFERRAL_ATTRIBUTION_ALREADY_LOCKED" });
            }
          }
        }
      }
      await client.query("COMMIT"); open = false;
    } catch (error) {
      if (open) { try { await client.query("ROLLBACK"); } catch { /* preserve failure */ } }
      const failure = error as { code?: unknown; name?: unknown };
      console.error("[abc-participant-register] trader-provisioning-failed", {
        code: typeof failure?.code === "string" ? failure.code : "UNCLASSIFIED",
        name: typeof failure?.name === "string" ? failure.name : "Error",
      });
      if (failure?.code === "23505") {
        return json(409, { error: "PARTICIPANT_IDENTITY_CONFLICT" });
      }
      return json(503, { error: "PARTICIPANT_REGISTRATION_TEMPORARILY_UNAVAILABLE" });
    } finally {
      client.release();
    }

    if (!trader) return json(503, { error: "PARTICIPANT_REGISTRATION_TEMPORARILY_UNAVAILABLE" });
    const waitingPeriodMs = body.waitingPeriodMs as number;
    const findActive = async (): Promise<QueueRow | undefined> => {
      const lookup = await pool.connect();
      try {
        const result = await lookup.query<QueueRow>(
          "SELECT id,status,waiting_period_ms::text,enqueued_at,waiting_started_at FROM abc_private.queue_entries WHERE trader_id=$1 AND status = ANY($2::text[]) ORDER BY enqueued_at DESC,id DESC LIMIT 1",
          [trader.id, [...ACTIVE]],
        );
        return result.rows[0];
      } finally { lookup.release(); }
    };

    try {
      let queue = await findActive();
      if (!queue) {
        const entry = await enqueueQueueEntry(pool, {
          traderId: trader.id,
          waitingPeriodMs,
          idempotencyKey: "participant:" + identity.id + ":" + key,
        });
        queue = {
          id: entry.id, status: entry.status, waiting_period_ms: String(entry.waitingPeriodMs),
          enqueued_at: entry.enqueuedAt, waiting_started_at: entry.waitingStartedAt,
        };
      }
      return json(200, {
        registered: true,
        ...(generatedReferralCode ? { referralCode: generatedReferralCode } : {}),
        queue: {
          id: queue.id,
          status: queue.status,
          waitingPeriodMs: Number(queue.waiting_period_ms),
          enqueuedAt: queue.enqueued_at.toISOString(),
          waitingStartedAt: queue.waiting_started_at?.toISOString() ?? null,
        },
      });
    } catch (error) {
      if ((error as Error).message.includes("already has an active queue entry")) {
        try {
          const existing = await findActive();
          if (existing) return json(200, {
            registered: true,
            queue: {
              id: existing.id, status: existing.status,
              waitingPeriodMs: Number(existing.waiting_period_ms),
              enqueuedAt: existing.enqueued_at.toISOString(),
              waitingStartedAt: existing.waiting_started_at?.toISOString() ?? null,
            },
          });
        } catch { /* return the service-unavailable response below */ }
      }
      const failure = error as { code?: unknown; name?: unknown };
      console.error("[abc-participant-register] queue-enrollment-failed", {
        code: typeof failure?.code === "string" ? failure.code : "UNCLASSIFIED",
        name: typeof failure?.name === "string" ? failure.name : "Error",
      });
      return json(503, { error: "QUEUE_ENROLLMENT_TEMPORARILY_UNAVAILABLE" });
    }
  };
}
