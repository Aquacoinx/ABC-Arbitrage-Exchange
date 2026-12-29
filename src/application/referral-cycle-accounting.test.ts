import test from "node:test";
import assert from "node:assert/strict";
import { accrueParticipantCycleReferralReward } from "./referral-accounting.js";
import type { SqlClient, SqlPool } from "./quote-issuer.js";

const cycleId = "00000000-0000-4000-8000-000000000001";
const traderId = "00000000-0000-4000-8000-000000000002";
const referrerId = "00000000-0000-4000-8000-000000000003";

function poolWith(options: { cycle?: Record<string, unknown>; rewardInserted?: boolean }) {
  const inserts: Array<{ sql: string; values: readonly unknown[] }> = [];
  const pool: SqlPool = {
    connect: async () => {
      const client: SqlClient = {
        query: async <Row = Record<string, unknown>>(sql: string, values: readonly unknown[] = []) => {
          if (sql.includes("FROM abc_private.participant_cycles c")) {
            return { rows: [options.cycle ?? {
              id: cycleId, trader_id: traderId, referrer_trader_id: referrerId,
              status: "SETTLED", actual_payout_usdg_atomic: "51100000",
              total_payout_usdg_atomic: "51100000", purchase_cost_usdg_atomic: "50000000",
              purchase_execution_cost_usdg_atomic: "10000", return_execution_cost_usdg_atomic: "10000",
              actual_payout_execution_cost_usdg_atomic: "30000",
              payout_tx_hash: "0x" + "11".repeat(32), settled_at: new Date(),
            }] as Row[], rowCount: 1 };
          }
          if (sql.includes("INSERT INTO abc_private.referral_rewards")) {
            inserts.push({ sql, values });
            return { rows: options.rewardInserted === false ? [] as Row[] : [{ id: "00000000-0000-4000-8000-000000000004", reward_usdg_atomic: "105000" }] as Row[], rowCount: options.rewardInserted === false ? 0 : 1 };
          }
          if (sql.includes("INSERT INTO abc_private.referral_ledger")) inserts.push({ sql, values });
          return { rows: [] as Row[], rowCount: 1 };
        },
        release: () => {},
      };
      return client;
    },
  };
  return { pool, inserts };
}

test("cycle referral reward is 10% of verified realized return after all execution costs", async () => {
  const { pool, inserts } = poolWith({});
  const result = await accrueParticipantCycleReferralReward(pool, cycleId);
  assert.equal(result.accrued, true);
  assert.equal(result.rewardUsdGAtomic, 105_000n);
  const reward = inserts.find((entry) => entry.sql.includes("INSERT INTO abc_private.referral_rewards"));
  assert.deepEqual(reward?.values, [cycleId, referrerId, traderId, "1050000", "105000"]);
});

test("cycle referral accrual is idempotent when the reward already exists", async () => {
  const { pool, inserts } = poolWith({ rewardInserted: false });
  const result = await accrueParticipantCycleReferralReward(pool, cycleId);
  assert.equal(result.accrued, false);
  assert.equal(inserts.some((entry) => entry.sql.includes("INSERT INTO abc_private.referral_ledger")), false);
});

test("cycle referral rewards are not accrued for principal-only cancellations", async () => {
  const { pool } = poolWith({
    cycle: {
      id: cycleId, trader_id: traderId, referrer_trader_id: referrerId,
      status: "CANCELLED", actual_payout_usdg_atomic: "50000000",
      total_payout_usdg_atomic: "50000000", purchase_cost_usdg_atomic: "50000000",
      purchase_execution_cost_usdg_atomic: "10000", return_execution_cost_usdg_atomic: "10000",
      actual_payout_execution_cost_usdg_atomic: "30000",
      payout_tx_hash: "0x" + "11".repeat(32), settled_at: new Date(),
    },
  });
  await assert.rejects(accrueParticipantCycleReferralReward(pool, cycleId), /finalized, verified participant cycle payout/);
});
