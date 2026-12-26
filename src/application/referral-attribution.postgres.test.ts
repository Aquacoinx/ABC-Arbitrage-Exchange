import test from "node:test";
import assert from "node:assert/strict";
import { Pool } from "pg";
import {
  createParticipantRegistrationHandler,
  type VerifiedParticipantIdentity,
} from "./participant-registration-api.js";

const pool = new Pool({
  host: process.env.PGHOST ?? "localhost",
  port: Number(process.env.PGPORT ?? 5432),
  user: process.env.PGUSER ?? "abc_test",
  password: process.env.PGPASSWORD ?? "abc_test",
  database: process.env.PGDATABASE ?? "abc_test",
  max: 2,
});

test("participant registration attributes a new trader to the supplied active referral code", async () => {
  const userId = "00000000-0000-4000-8000-0000000000f6";
  const referrerWallet = "0x00000000000000000000000000000000000000f6";
  const referredWallet = "0x00000000000000000000000000000000000000f7";
  const referralCode = "A1B2C3D4E5F60718";
  const cleanup = async () => {
    await pool.query(
      `DELETE FROM abc_private.queue_entries
        WHERE trader_id IN (
          SELECT id FROM abc_private.traders
           WHERE auth_user_id=$1 OR wallet_address=$2
        )`,
      [userId, referrerWallet],
    );
    await pool.query(
      "DELETE FROM abc_private.traders WHERE auth_user_id=$1 OR wallet_address=$2",
      [userId, referrerWallet],
    );
  };
  const identity: VerifiedParticipantIdentity = { id: userId, walletAddress: referredWallet };
  try {
    await cleanup();
    const referrer = await pool.query<{ id: string }>(
      "INSERT INTO abc_private.traders(wallet_address,referral_code) VALUES($1,$2) RETURNING id",
      [referrerWallet, referralCode],
    );
    const handler = createParticipantRegistrationHandler(
      pool,
      async (token) => token === "verified-referral-session" ? identity : null,
      true,
    );
    const response = await handler(new Request("https://local.test/api/participant/register", {
      method: "POST",
      headers: {
        authorization: "Bearer verified-referral-session",
        "content-type": "application/json",
        "idempotency-key": "referral-attribution-e2e",
      },
      body: JSON.stringify({ waitingPeriodMs: 3_600_000, referralCode }),
    }));
    const body = await response.json() as { registered: boolean; referralCode?: string };
    assert.equal(response.status, 200);
    assert.equal(body.registered, true);
    assert.match(body.referralCode ?? "", /^[A-F0-9]{16}$/);
    const referred = await pool.query<{ referred_by_trader_id: string | null; referral_code: string | null }>(
      "SELECT referred_by_trader_id,referral_code FROM abc_private.traders WHERE auth_user_id=$1",
      [userId],
    );
    assert.equal(referred.rows.length, 1);
    assert.equal(referred.rows[0]!.referred_by_trader_id, referrer.rows[0]!.id);
    assert.match(referred.rows[0]!.referral_code ?? "", /^[A-F0-9]{16}$/);
  } finally {
    await cleanup();
  }
});

test.after(async () => { await pool.end(); });
