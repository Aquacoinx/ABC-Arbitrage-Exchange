import test from "node:test";
import assert from "node:assert/strict";
import { Pool } from "pg";
import { randomBytes, randomUUID } from "node:crypto";
import { createParticipantRegistrationHandler, type VerifiedParticipantIdentity } from "./participant-registration-api.js";
import { createParticipantReferralHandler } from "./referral-api.js";

const pool = new Pool({
  host: process.env.PGHOST ?? "localhost",
  port: Number(process.env.PGPORT ?? 5432),
  user: process.env.PGUSER ?? "abc_test",
  password: process.env.PGPASSWORD ?? "abc_test",
  database: process.env.PGDATABASE ?? "abc_test",
  max: 4,
});

function testIdentity(): VerifiedParticipantIdentity {
  return {
    id: randomUUID(),
    walletAddress: "0x" + randomBytes(20).toString("hex"),
  };
}
const referrer = testIdentity();
const referred = testIdentity();
const late = testIdentity();
const duplicateWallet: VerifiedParticipantIdentity = {
  id: randomUUID(),
  walletAddress: referred.walletAddress,
};

test("referral registration count is separate from eligible and rewarded referrals", async () => {
  const identities = new Map([
    ["referrer-session", referrer],
    ["referred-session", referred],
    ["late-session", late],
    ["duplicate-session", duplicateWallet],
  ]);
  const register = createParticipantRegistrationHandler(
    pool, async (token) => identities.get(token) ?? null, true,
  );
  const referralSummary = createParticipantReferralHandler(
    pool, async (token) => {
      const identity = identities.get(token);
      return identity ? { id: identity.id } : null;
    }, true,
  );

  const cleanup = async () => {
    const traderIds = await pool.query<{id:string}>(
      "SELECT id FROM abc_private.traders WHERE auth_user_id=ANY($1::uuid[])",
      [[referrer.id, referred.id, late.id, duplicateWallet.id]],
    );
    const ids = traderIds.rows.map((row) => row.id);
    if (ids.length) {
      await pool.query("DELETE FROM abc_private.referral_ledger WHERE referrer_trader_id=ANY($1::uuid[])", [ids]).catch(() => {});
      await pool.query("DELETE FROM abc_private.referral_rewards WHERE referrer_trader_id=ANY($1::uuid[]) OR referred_trader_id=ANY($1::uuid[])", [ids]).catch(() => {});
      await pool.query("DELETE FROM abc_private.settlements WHERE trader_id=ANY($1::uuid[])", [ids]).catch(() => {});
      await pool.query("DELETE FROM abc_private.settlement_intents WHERE trader_id=ANY($1::uuid[])", [ids]).catch(() => {});
      await pool.query("DELETE FROM abc_private.quote_reservations WHERE quote_id IN (SELECT id FROM abc_private.quotes WHERE trader_id=ANY($1::uuid[]))", [ids]).catch(() => {});
      await pool.query("DELETE FROM abc_private.quotes WHERE trader_id=ANY($1::uuid[])", [ids]);
      await pool.query("DELETE FROM abc_private.queue_entries WHERE trader_id=ANY($1::uuid[])", [ids]);
    }
    for (const id of [referred.id, late.id, referrer.id]) {
      await pool.query("DELETE FROM abc_private.traders WHERE auth_user_id=$1", [id]);
    }
  };

  const makeRequest = (token: string, key: string, referralCode?: string) => new Request(
    "https://local.test/api/participant/register",
    {
      method: "POST",
      headers: {
        authorization: "Bearer " + token,
        "content-type": "application/json",
        "idempotency-key": key,
      },
      body: JSON.stringify({
        waitingPeriodMs: 3_600_000,
        ...(referralCode ? { referralCode } : {}),
      }),
    },
  );

  try {
    await cleanup();

    const referrerResponse = await register(makeRequest("referrer-session", "referral-referrer"));
    const referrerBody = await referrerResponse.json() as { referralCode?: string };
    assert.equal(referrerResponse.status, 200);
    assert.match(referrerBody.referralCode ?? "", /^[A-Z0-9]{8,16}$/);
    const code = referrerBody.referralCode!;

    const referredResponse = await register(makeRequest("referred-session", "referral-referred", code));
    assert.equal(referredResponse.status, 200);

    const summary = await referralSummary(new Request("https://local.test/api/participant/referrals", {
      headers: { authorization: "Bearer referrer-session" },
    }));
    const summaryBody = await summary.json() as {
      referredParticipants: number; eligibleReferrals: number; accruedUsdGAtomic: string;
    };
    assert.equal(summary.status, 200);
    assert.equal(summaryBody.referredParticipants, 1);
    assert.equal(summaryBody.eligibleReferrals, 0);
    assert.equal(summaryBody.accruedUsdGAtomic, "0");

    const duplicate = await register(makeRequest("duplicate-session", "referral-duplicate-wallet", code));
    assert.equal(duplicate.status, 409);

    const selfReferral = await register(makeRequest("referrer-session", "referral-self", code));
    const selfBody = await selfReferral.json() as { error: string };
    assert.equal(selfReferral.status, 400);
    assert.equal(selfBody.error, "SELF_REFERRAL_NOT_ALLOWED");

    const invalidReferral = await register(makeRequest("late-session", "referral-invalid", "NOTAREALCODE"));
    const invalidBody = await invalidReferral.json() as { error: string };
    assert.equal(invalidReferral.status, 400);
    assert.equal(invalidBody.error, "REFERRAL_CODE_NOT_FOUND");

    const lateFirst = await register(makeRequest("late-session", "referral-late-first"));
    assert.equal(lateFirst.status, 200);
    const lateAttempt = await register(makeRequest("late-session", "referral-late-second", code));
    const lateBody = await lateAttempt.json() as { error: string };
    assert.equal(lateAttempt.status, 409);
    assert.equal(lateBody.error, "REFERRAL_ATTRIBUTION_ALREADY_LOCKED");

    const after = await referralSummary(new Request("https://local.test/api/participant/referrals", {
      headers: { authorization: "Bearer referrer-session" },
    }));
    const afterBody = await after.json() as { referredParticipants: number; eligibleReferrals: number };
    assert.equal(afterBody.referredParticipants, 1);
    assert.equal(afterBody.eligibleReferrals, 0);
  } finally {
    await cleanup();
  }
});

test.after(async () => {
  await pool.end();
});
