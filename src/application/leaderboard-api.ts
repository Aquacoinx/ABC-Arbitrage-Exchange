import type { SqlPool } from "./quote-issuer.js";

interface LeaderRow {
  participant: string;
  metric: string;
}

function json(status: number, body: Record<string, unknown>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "public, max-age=60, stale-while-revalidate=60",
      "x-content-type-options": "nosniff",
    },
  });
}

/** Public, privacy-preserving rankings. Only finalized settlements and accrued referral rewards count. */
export function createLeaderboardHandler(pool: SqlPool) {
  return async (request: Request): Promise<Response> => {
    if (request.method !== "GET") return json(405, { error: "METHOD_NOT_ALLOWED" });
    const client = await pool.connect();
    try {
      const queryTasks = [
        () => client.query<LeaderRow>(
          `SELECT 'ABC Member • ' || upper(right(t.wallet_address,4)) AS participant,
                  max(cycle_values.principal)::text AS metric
             FROM (
               SELECT s.trader_id,COALESCE(s.actual_purchase_cost_usdg_atomic,q.purchase_cost_usdg_atomic) AS principal
                 FROM abc_private.settlements s
                 JOIN abc_private.quotes q ON q.id=s.quote_id AND q.trader_id=s.trader_id
                WHERE s.finalized=true
               UNION ALL
               SELECT c.trader_id,c.purchase_cost_usdg_atomic
                 FROM abc_private.participant_cycles c
                WHERE c.status='SETTLED'
             ) cycle_values
             JOIN abc_private.traders t ON t.id=cycle_values.trader_id
            GROUP BY t.id,t.wallet_address
            ORDER BY max(cycle_values.principal) DESC,t.id
            LIMIT 10`,
        ),
        () => client.query<LeaderRow>(
          `SELECT 'ABC Member • ' || upper(right(t.wallet_address,4)) AS participant,
                  sum(GREATEST(profit_values.realized,0))::text AS metric
             FROM (
               SELECT s.trader_id,COALESCE(s.realized_return_usdg_atomic,0) AS realized
                 FROM abc_private.settlements s
                WHERE s.finalized=true
               UNION ALL
               SELECT c.trader_id,
                      c.actual_payout_usdg_atomic - c.purchase_cost_usdg_atomic
                        - c.purchase_execution_cost_usdg_atomic - c.return_execution_cost_usdg_atomic
                        - c.actual_payout_execution_cost_usdg_atomic AS realized
                 FROM abc_private.participant_cycles c
                WHERE c.status='SETTLED' AND c.actual_payout_execution_cost_usdg_atomic IS NOT NULL
             ) profit_values
             JOIN abc_private.traders t ON t.id=profit_values.trader_id
            GROUP BY t.id,t.wallet_address
           HAVING sum(GREATEST(profit_values.realized,0)) > 0
            ORDER BY sum(GREATEST(profit_values.realized,0)) DESC,t.id
            LIMIT 10`,
        ),
        () => client.query<LeaderRow>(
          `SELECT 'ABC Member • ' || upper(right(t.wallet_address,4)) AS participant,
                  count(DISTINCT rr.referred_trader_id)::text AS metric
             FROM abc_private.referral_rewards rr
             JOIN abc_private.traders t ON t.id=rr.referrer_trader_id
            WHERE (rr.settlement_id IS NOT NULL AND EXISTS (
                     SELECT 1 FROM abc_private.settlements s
                      WHERE s.id=rr.settlement_id AND s.finalized=true))
               OR (rr.participant_cycle_id IS NOT NULL AND EXISTS (
                     SELECT 1 FROM abc_private.participant_cycles c
                      WHERE c.id=rr.participant_cycle_id AND c.status='SETTLED'))
            GROUP BY t.id,t.wallet_address
            ORDER BY count(DISTINCT rr.referred_trader_id) DESC,t.id
            LIMIT 10`,
        ),
        () => client.query<LeaderRow>(
          `SELECT 'ABC Member • ' || upper(right(t.wallet_address,4)) AS participant,
                  sum(rr.reward_usdg_atomic)::text AS metric
             FROM abc_private.referral_rewards rr
             JOIN abc_private.traders t ON t.id=rr.referrer_trader_id
            WHERE (rr.settlement_id IS NOT NULL AND EXISTS (
                     SELECT 1 FROM abc_private.settlements s
                      WHERE s.id=rr.settlement_id AND s.finalized=true))
               OR (rr.participant_cycle_id IS NOT NULL AND EXISTS (
                     SELECT 1 FROM abc_private.participant_cycles c
                      WHERE c.id=rr.participant_cycle_id AND c.status='SETTLED'))
            GROUP BY t.id,t.wallet_address
            ORDER BY sum(rr.reward_usdg_atomic) DESC,t.id
            LIMIT 10`,
        ),
      ];
      const queryResults: Array<{ rows: LeaderRow[] }> = [];
      for (const query of queryTasks) queryResults.push(await query());
      const [highestCycle, highestProfit, mostReferrals, highestReferralEarnings] = queryResults;
      const rows = (result: { rows: LeaderRow[] }) => result.rows.map((row, index) => ({
        rank: index + 1,
        participant: row.participant,
        metric: row.metric,
      }));
      return json(200, {
        updatedAt: new Date().toISOString(),
        eligibility: "FINALIZED_SETTLEMENTS_AND_CYCLES_ONLY",
        categories: {
          highestCycle: rows(highestCycle),
          highestRealizedProfit: rows(highestProfit),
          mostEligibleReferrals: rows(mostReferrals),
          highestReferralEarnings: rows(highestReferralEarnings),
        },
      });
    } catch {
      return json(503, { error: "LEADERBOARD_TEMPORARILY_UNAVAILABLE" });
    } finally {
      client.release();
    }
  };
}
