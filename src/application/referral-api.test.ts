import test from "node:test";
import assert from "node:assert/strict";
import { createParticipantReferralHandler } from "./referral-api.js";
import type { SqlPool } from "./quote-issuer.js";

const traderId = "00000000-0000-4000-8000-000000000301";
function fixture(balance = "0", operationsSufficient = true) {
  let connections = 0;
  const pool = {
    connect: async () => {
      connections++;
      return {
        query: async <Row = Record<string, unknown>>(sql: string) => {
          if (sql.startsWith("SELECT id,referral_code")) {
            return { rows: [{ id: traderId, referral_code: "ABC123456789" }] as Row[], rowCount: 1 };
          }
          if (sql.includes("SELECT t.referral_code")) {
            return { rows: [{
              referral_code: "ABC123456789", referred_count: "0", eligible_count: "0",
              accrued: balance, balance, latest_status: null, latest_amount: null,
              operations_sufficient: operationsSufficient,
            }] as Row[], rowCount: 1 };
          }
          return { rows: [] as Row[], rowCount: 1 };
        },
        release: () => {},
      };
    },
  } as unknown as SqlPool;
  return { pool, getConnections: () => connections };
}
const verify = async (token: string) => token === "valid" ? { id: "auth-user-1" } : null;

test("referral withdrawal fails closed when live Treasury USDG liquidity is not verified", async () => {
  const f = fixture();
  const handler = createParticipantReferralHandler(f.pool, verify, true, async () => false);
  const response = await handler(new Request("https://local.test/api/referrals", {
    method: "POST", headers: { authorization: "Bearer valid", "idempotency-key": "test-withdrawal" },
  }));
  assert.equal(response.status, 409);
  assert.deepEqual(await response.json(), { error: "OPERATIONS_LIQUIDITY_NOT_VERIFIED" });
  assert.equal(f.getConnections(), 1, "must not create or reserve a withdrawal without liquid backing");
});

test("referral summary disables eligibility when the wallet lacks live liquidity", async () => {
  const f = fixture("10000000", true);
  const handler = createParticipantReferralHandler(f.pool, verify, true, async () => false);
  const response = await handler(new Request("https://local.test/api/referrals", {
    method: "GET", headers: { authorization: "Bearer valid" },
  }));
  assert.equal(response.status, 200);
  const body = await response.json() as { operationsFundsSufficient: boolean; withdrawalEligible: boolean };
  assert.equal(body.operationsFundsSufficient, false);
  assert.equal(body.withdrawalEligible, false);
});

test("referral summary disables eligibility when the database operations allocation is insufficient", async () => {
  const f = fixture("10000000", false);
  const handler = createParticipantReferralHandler(f.pool, verify, true, async () => true);
  const response = await handler(new Request("https://local.test/api/referrals", {
    method: "GET", headers: { authorization: "Bearer valid" },
  }));
  assert.equal(response.status, 200);
  const body = await response.json() as { operationsFundsSufficient: boolean; withdrawalEligible: boolean };
  assert.equal(body.operationsFundsSufficient, false);
  assert.equal(body.withdrawalEligible, false);
});

test("referral summary reports eligible only when minimum, accounting and live liquidity all pass", async () => {
  const f = fixture("10000000", true);
  const handler = createParticipantReferralHandler(f.pool, verify, true, async () => true);
  const response = await handler(new Request("https://local.test/api/referrals", {
    method: "GET", headers: { authorization: "Bearer valid" },
  }));
  assert.equal(response.status, 200);
  const body = await response.json() as { operationsFundsSufficient: boolean; withdrawalEligible: boolean };
  assert.equal(body.operationsFundsSufficient, true);
  assert.equal(body.withdrawalEligible, true);
});

test("referral liquidity verification errors fail closed", async () => {
  const f = fixture();
  const handler = createParticipantReferralHandler(f.pool, verify, true, async () => {
    throw new Error("RPC unavailable");
  });
  const response = await handler(new Request("https://local.test/api/referrals", {
    method: "POST", headers: { authorization: "Bearer valid", "idempotency-key": "test-withdrawal-rpc-error" },
  }));
  assert.equal(response.status, 409);
  assert.deepEqual(await response.json(), { error: "OPERATIONS_LIQUIDITY_NOT_VERIFIED" });
});
