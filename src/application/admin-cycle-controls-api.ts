import type { SqlPool } from "./quote-issuer.js";
import { ABC_PONS_V4_MARKET } from "./abc-pons-v4-market.js";
import { planAdminCycleMutation, type AdminCycleAction } from "./admin-cycle-controls.js";

interface AdminIdentity { id: string; walletAddress: string; }
interface AdminCycleRow {
  id: string; status: string; wallet_address: string;
  hold_eligible_at: Date; return_tx_hash: string | null; payout_tx_hash: string | null;
  purchase_cost_usdg_atomic: string; payout_queue_entered_at: Date | null;
  updated_at: Date;
}
interface AdminCycleDependencies {
  pool: SqlPool;
  verifyIdentity: (token: string) => Promise<AdminIdentity | null>;
}
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const json = (status: number, body: Record<string, unknown>) => new Response(JSON.stringify(body), {
  status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "private, no-store", vary: "authorization" },
});
function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

export function createAdminCycleControlsHandler(deps: AdminCycleDependencies) {
  return async (request: Request): Promise<Response> => {
    if (request.method !== "GET" && request.method !== "POST") return json(405, { error: "METHOD_NOT_ALLOWED" });
    const match = /^Bearer (\S+)$/i.exec(request.headers.get("authorization") ?? "");
    if (!match) return json(401, { error: "AUTHENTICATION_REQUIRED" });
    let identity: AdminIdentity | null = null;
    try { identity = await deps.verifyIdentity(match[1]!); } catch { /* fail closed */ }
    const centralWallet = ABC_PONS_V4_MARKET.centralWallet.toLowerCase();
    if (!identity || identity.walletAddress.toLowerCase() !== centralWallet) {
      return json(403, { error: "ABC_ADMIN_TREASURY_WALLET_REQUIRED" });
    }

    const client = await deps.pool.connect();
    try {
      const operator = await client.query(
        `SELECT 1 FROM abc_private.traders
          WHERE auth_user_id=$1 AND lower(wallet_address)=$2 AND status='ACTIVE'`,
        [identity.id, centralWallet],
      );
      if (!operator.rows[0]) return json(403, { error: "ABC_ADMIN_NOT_REGISTERED" });

      if (request.method === "GET") {
        const result = await client.query<AdminCycleRow>(
          `SELECT id,status,lower(wallet_address) AS wallet_address,hold_eligible_at,
                  return_tx_hash,payout_tx_hash,purchase_cost_usdg_atomic::text,
                  payout_queue_entered_at,updated_at
             FROM abc_private.participant_cycles
            WHERE status IN ('PURCHASE_VERIFIED','HOLD_ELIGIBLE','RETURN_QUOTED','PAYOUT_QUEUED','CANCEL_PENDING')
            ORDER BY CASE WHEN status='CANCEL_PENDING' THEN 0 ELSE 1 END,
                     COALESCE(payout_queue_entered_at,hold_eligible_at),id
            LIMIT 200`,
        );
        const audit = await client.query(
          `SELECT id,cycle_id,actor_wallet_address,action,reason,previous_status,new_status,
                  previous_hold_eligible_at,new_hold_eligible_at,created_at
             FROM abc_private.admin_cycle_action_audit
            ORDER BY created_at DESC LIMIT 50`,
        );
        return json(200, {
          cycles: result.rows.map((row) => ({
            cycleId: row.id, status: row.status, participantWallet: row.wallet_address,
            holdEligibleAt: row.hold_eligible_at.toISOString(),
            returnSubmitted: !!row.return_tx_hash, payoutSubmitted: !!row.payout_tx_hash,
            purchaseCostUsdGAtomic: row.purchase_cost_usdg_atomic,
            payoutQueueEnteredAt: row.payout_queue_entered_at?.toISOString() ?? null,
          })),
          recentActions: audit.rows,
        });
      }

      let body: unknown;
      try { body = await request.json(); } catch { return json(400, { error: "INVALID_JSON" }); }
      if (!isRecord(body) || typeof body.cycleId !== "string" || !UUID.test(body.cycleId) ||
          typeof body.reason !== "string" || body.reason.trim().length < 10 || body.reason.trim().length > 500 ||
          !["APPROVE_EARLY", "EXTEND_WAIT", "CANCEL_PAYOUT"].includes(String(body.action))) {
        return json(400, { error: "INVALID_ADMIN_CYCLE_ACTION" });
      }
      const action: AdminCycleAction = body.action === "APPROVE_EARLY"
        ? { type: "APPROVE_EARLY" }
        : body.action === "EXTEND_WAIT"
          ? { type: "EXTEND_WAIT", minutes: body.minutes as number }
          : { type: "CANCEL_PAYOUT" };

      await client.query("BEGIN ISOLATION LEVEL READ COMMITTED");
      try {
        // Match the quote path's treasury-before-cycle lock order and fail closed
        // when there is no currently available buyback reserve.
        if (action.type === "APPROVE_EARLY") {
          const reserve = await client.query<{ buyback_available_usdg: string }>(
            "SELECT buyback_available_usdg::text FROM abc_private.treasury_state WHERE singleton=true FOR UPDATE",
          );
          if (!reserve.rows[0] || BigInt(reserve.rows[0].buyback_available_usdg) <= 0n) {
            await client.query("ROLLBACK");
            return json(409, { error: "VERIFIED_BUYBACK_RESERVE_UNAVAILABLE" });
          }
        }
        const locked = await client.query<AdminCycleRow>(
          `SELECT id,status,lower(wallet_address) AS wallet_address,hold_eligible_at,
                  return_tx_hash,payout_tx_hash,purchase_cost_usdg_atomic::text,
                  payout_queue_entered_at,updated_at
             FROM abc_private.participant_cycles WHERE id=$1 FOR UPDATE`,
          [body.cycleId],
        );
        const cycle = locked.rows[0];
        if (!cycle) {
          await client.query("ROLLBACK");
          return json(404, { error: "PARTICIPANT_CYCLE_NOT_FOUND" });
        }
        const mutation = planAdminCycleMutation({
          id: cycle.id, status: cycle.status, holdEligibleAt: new Date(cycle.hold_eligible_at),
          returnTxHash: cycle.return_tx_hash, payoutTxHash: cycle.payout_tx_hash,
        }, action, new Date());
        if (mutation.kind === "UPDATE_HOLD") {
          await client.query(
            `UPDATE abc_private.participant_cycles
                SET status=$2,hold_eligible_at=$3,updated_at=clock_timestamp()
              WHERE id=$1`,
            [cycle.id, mutation.status, mutation.holdEligibleAt],
          );
        } else if (mutation.kind === "CANCEL_PAYOUT") {
          const changed = await client.query(
            `UPDATE abc_private.participant_cycles
                SET status='CANCEL_PENDING',updated_at=clock_timestamp()
              WHERE id=$1 AND status='PAYOUT_QUEUED' AND payout_tx_hash IS NULL`,
            [cycle.id],
          );
          if (changed.rowCount !== 1) throw new Error("CYCLE_CANCELLATION_STATE_CHANGED");
        }
        await client.query(
          `INSERT INTO abc_private.admin_cycle_action_audit
             (cycle_id,actor_auth_user_id,actor_wallet_address,action,reason,
              previous_status,new_status,previous_hold_eligible_at,new_hold_eligible_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
          [cycle.id,identity.id,centralWallet,action.type,body.reason.trim(),cycle.status,
           mutation.status,cycle.hold_eligible_at,
           mutation.kind === "UPDATE_HOLD" ? mutation.holdEligibleAt : cycle.hold_eligible_at],
        );
        await client.query("COMMIT");
        return json(200, {
          cycleId: cycle.id, action: action.type, status: mutation.status,
          holdEligibleAt: mutation.kind === "UPDATE_HOLD" ? mutation.holdEligibleAt.toISOString() : cycle.hold_eligible_at.toISOString(),
          note: action.type === "APPROVE_EARLY"
            ? "Eligibility was advanced only. A quote remains subject to live market evidence and verified Treasury reserve."
            : action.type === "CANCEL_PAYOUT"
              ? "Cancellation is queued as principal-only. It is not a completed refund until payout receipt finality is verified."
              : "Waiting period extended. No funds were moved.",
        });
      } catch (error) {
        await client.query("ROLLBACK").catch(() => undefined);
        const code = error instanceof Error ? error.message : "ADMIN_ACTION_FAILED";
        if (/NOT_ALLOWED|OUT_OF_RANGE|ALREADY_HOLD_ELIGIBLE|REQUIRES_VERIFIED_RETURN|AFTER_PAYOUT_SUBMISSION/.test(code)) {
          return json(409, { error: code });
        }
        throw error;
      }
    } catch (error) {
      console.error("[abc-admin-cycle-controls] failed", error instanceof Error ? error.message : "unknown");
      return json(503, { error: "ADMIN_CYCLE_CONTROLS_UNAVAILABLE" });
    } finally {
      client.release();
    }
  };
}
