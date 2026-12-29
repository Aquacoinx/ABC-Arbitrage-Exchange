import type { SqlClient, SqlPool } from "./quote-issuer.js";
import { estimateParticipantWait, type QueueStatus } from "../domain/queue.js";
import { startNextQueueEntry, advanceQueueEntryToAnalysis } from "./queue-service.js";

export interface SupabaseIdentity { id: string; }
export type AccessTokenVerifier = (token: string) => Promise<SupabaseIdentity | null>;

export function createSupabaseAccessTokenVerifier(
  supabaseUrl: string, anonKey: string, request: typeof fetch = fetch,
): AccessTokenVerifier {
  const base = supabaseUrl.replace(/\/+$/, "");
  if (!/^https:\/\//i.test(base) || !anonKey.trim()) throw new Error("Supabase Auth URL and anon key are required");
  return async (token) => {
    if (!token || token.length > 16_384) return null;
    try {
      const response = await request(base + "/auth/v1/user", {
        method: "GET",
        headers: { apikey: anonKey, authorization: "Bearer " + token },
        signal: AbortSignal.timeout(5_000),
      });
      if (!response.ok) return null;
      const body: unknown = await response.json();
      if (!body || typeof body !== "object" || !("id" in body) ||
          typeof body.id !== "string" ||
          !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(body.id)) return null;
      return { id: body.id };
    } catch { return null; }
  };
}

interface ParticipantQueueRow {
  queue_entry_id: string;
  queue_status: QueueStatus; queue_position: number; queued_ahead_count: number;
  waiting_started_at: Date | null; waiting_period_ms: string; throughput_per_hour: string | null;
  quote_id: string | null; quote_status: string | null; settlement_intent_status: string | null;
  quote_purchase_cost_usdg_atomic: string | null; quote_buyback_amount_usdg_atomic: string | null;
  quote_abc_quantity_atomic: string | null; quote_analysis_evidence: Record<string, unknown> | null;
  quote_net_return_usdg_atomic: string | null; quote_net_return_bps: number | null; quote_expires_at: Date | null;
}
function json(status: number, body: Record<string, unknown>): Response {
  return new Response(JSON.stringify(body), { status, headers: {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "private, no-store", vary: "authorization",
  }});
}

/** Authenticated, participant-scoped status. Never accepts caller-supplied wallet or trader IDs. */

interface LatestSettlementRow {
  id: string;
  transaction_hash: string;
  project_paid_usdg_atomic: string;
  project_received_abc_atomic: string;
  realized_return_usdg_atomic: string;
  realized_return_bps: number;
  settled_at: Date;
}
async function latestSettlementForUser(client: SqlClient, userId: string) {
  const result = await client.query<LatestSettlementRow>(
    `SELECT s.id, s.transaction_hash,
            s.project_paid_usdg_atomic::text, s.project_received_abc_atomic::text,
            s.realized_return_usdg_atomic::text, s.realized_return_bps, s.settled_at
       FROM abc_private.settlements s
       JOIN abc_private.traders t ON t.id=s.trader_id
      WHERE t.auth_user_id=$1 AND s.finalized=true
      ORDER BY s.settled_at DESC LIMIT 1`,
    [userId],
  );
  const row = result.rows[0];
  return row ? {
    id: row.id,
    payoutTransactionHash: row.transaction_hash,
    projectPaidUsdGAtomic: row.project_paid_usdg_atomic,
    projectReceivedAbcAtomic: row.project_received_abc_atomic,
    realizedReturnUsdGAtomic: row.realized_return_usdg_atomic,
    realizedReturnBps: String(row.realized_return_bps),
    settledAt: row.settled_at.toISOString(),
  } : null;
}

export function createParticipantStatusHandler(pool: SqlPool, verifyAccessToken: AccessTokenVerifier) {
  return async (request: Request): Promise<Response> => {
    if (request.method !== "GET") return json(405, { error: "METHOD_NOT_ALLOWED" });
    const match = /^Bearer ([^\s]+)$/i.exec(request.headers.get("authorization") ?? "");
    if (!match) return json(401, { error: "AUTHENTICATION_REQUIRED" });
    const identity = await verifyAccessToken(match[1]!);
    if (!identity) return json(401, { error: "INVALID_SESSION" });
    const client = await pool.connect();
    try {
      // The status poll is also the queue's lightweight scheduler. Queue-service
      // transitions are row-locked and idempotent, so concurrent participant
      // refreshes cannot start the same entry twice. This keeps queue progress
      // alive on plans where frequent scheduled jobs are unavailable.
      await startNextQueueEntry(pool);
      const currentQueue = await client.query<{ id: string; status: QueueStatus }>(
        "SELECT q.id::text AS id,q.status FROM abc_private.traders t " +
        "JOIN abc_private.queue_entries q ON q.trader_id=t.id " +
        "WHERE t.auth_user_id=$1 AND t.status='ACTIVE' " +
        "AND q.status IN ('QUEUED','WAITING','ANALYSIS','QUOTED') " +
        "ORDER BY q.enqueued_at DESC,q.id DESC LIMIT 1",
        [identity.id],
      );
      const current = currentQueue.rows[0];
      if (current?.status === "WAITING") {
        await advanceQueueEntryToAnalysis(pool, current.id);
      }
      const result = await client.query<ParticipantQueueRow>(
        "SELECT q.id::text AS queue_entry_id, q.status AS queue_status, " +
        "(SELECT count(*)::integer + 1 FROM abc_private.queue_entries ahead " +
        " WHERE ahead.status IN ('QUEUED','WAITING') " +
        " AND (ahead.enqueued_at,ahead.id) < (q.enqueued_at,q.id)) AS queue_position, " +
        "(SELECT count(*)::integer FROM abc_private.queue_entries ahead " +
        " WHERE ahead.status = 'QUEUED' " +
        " AND (ahead.enqueued_at,ahead.id) < (q.enqueued_at,q.id)) AS queued_ahead_count, " +
        "q.waiting_started_at,q.waiting_period_ms::text, " +
        "(SELECT count(*)::numeric / 24 FROM abc_private.queue_entries done " +
        " WHERE done.status='COMPLETED' AND done.completed_at >= clock_timestamp()-interval '24 hours') AS throughput_per_hour, " +
        "active_quote.id::text AS quote_id, active_quote.status AS quote_status, " +
        "settlement_intent.status AS settlement_intent_status, " +
        "active_quote.purchase_cost_usdg_atomic::text AS quote_purchase_cost_usdg_atomic, " +
        "active_quote.buyback_amount_usdg_atomic::text AS quote_buyback_amount_usdg_atomic, " +
        "active_quote.abc_quantity_atomic::text AS quote_abc_quantity_atomic, " +
        "active_quote.analysis_evidence AS quote_analysis_evidence, " +
        "active_quote.net_return_usdg_atomic::text AS quote_net_return_usdg_atomic, " +
        "active_quote.net_return_bps AS quote_net_return_bps, " +
        "active_quote.expires_at AS quote_expires_at " +
        "FROM abc_private.traders t JOIN abc_private.queue_entries q ON q.trader_id=t.id " +
        "LEFT JOIN LATERAL (SELECT quote.id, quote.status, quote.purchase_cost_usdg_atomic, quote.buyback_amount_usdg_atomic, " +
        " quote.abc_quantity_atomic, quote.analysis_evidence, quote.net_return_usdg_atomic, quote.net_return_bps, quote.expires_at " +
        " FROM abc_private.quotes quote WHERE quote.queue_entry_id=q.id AND quote.trader_id=t.id " +
        " AND ((quote.status='ISSUED' AND quote.expires_at + interval '10 minutes' > clock_timestamp()) OR quote.status='ACCEPTED') " +
        " ORDER BY quote.issued_at DESC LIMIT 1) active_quote ON true " +
        "LEFT JOIN LATERAL (SELECT intent.status FROM abc_private.settlement_intents intent " +
        " WHERE intent.quote_id=active_quote.id LIMIT 1) settlement_intent ON true " +
        "WHERE t.auth_user_id=$1 AND t.status='ACTIVE' " +
        "AND q.status IN ('QUEUED','WAITING','ANALYSIS','QUOTED') " +
        "ORDER BY q.enqueued_at DESC,q.id DESC LIMIT 1",
        [identity.id],
      );
      const row = result.rows[0];
      if (!row) {
        const profile = await client.query("SELECT 1 FROM abc_private.traders WHERE auth_user_id=$1 AND status='ACTIVE' LIMIT 1", [identity.id]);
        if (!profile.rows.length) return json(403, { error: "PARTICIPANT_PROFILE_NOT_PROVISIONED" });
        return json(200, {
          queue: { id: null, status: "NOT_QUEUED", position: null, estimatedWaitMs: null, waitingTimeRemainingMs: null },
          activeQuote: null, latestSettlement: await latestSettlementForUser(client, identity.id),
          estimatedProfit: null, opportunityAvailable: false,
        });
      }
      const throughput = row.throughput_per_hour === null ? 0 : Number(row.throughput_per_hour);
      const wait = estimateParticipantWait(
        row.queue_status,
        row.queued_ahead_count,
        throughput,
        Number(row.waiting_period_ms),
        row.waiting_started_at?.getTime() ?? null,
        Date.now(),
      );
      const hasActiveQuote = row.queue_status === "QUOTED" &&
        row.quote_id !== null &&
        row.quote_net_return_usdg_atomic !== null &&
        row.quote_net_return_bps !== null &&
        (row.quote_status === "ACCEPTED" ||
          (row.quote_expires_at instanceof Date && row.quote_expires_at.getTime() + 10 * 60_000 > Date.now()));
      return json(200, {
        queue: { id: row.queue_entry_id, status: row.queue_status, position: row.queue_position,
          estimatedWaitMs: wait.estimatedWaitMs,
          estimatedQueueDelayMs: wait.estimatedQueueDelayMs,
          waitingTimeRemainingMs: wait.waitingTimeRemainingMs },
        activeQuote: hasActiveQuote ? {
          id: row.quote_id!,
          status: row.quote_status,
          settlementIntentStatus: row.settlement_intent_status,
          purchaseCostUsdGAtomic: row.quote_purchase_cost_usdg_atomic,
          buybackAmountUsdGAtomic: row.quote_buyback_amount_usdg_atomic,
          abcQuantityAtomic: row.quote_abc_quantity_atomic,
          marketSellValueUsdGAtomic: String(row.quote_analysis_evidence?.marketSellValueUsdGAtomic ?? ""),
          minimumMarketSellValueUsdGAtomic: String(row.quote_analysis_evidence?.minimumMarketSellValueUsdGAtomic ?? ""),
          targetReturnBps: String(row.quote_analysis_evidence?.targetReturnBps ?? ""),
          executionCostsUsdGAtomic: String(row.quote_analysis_evidence?.executionCostsUsdGAtomic ?? ""),
          netReturnUsdGAtomic: row.quote_net_return_usdg_atomic,
          netReturnBps: String(row.quote_net_return_bps),
          expiresAt: row.quote_expires_at!.toISOString(),
        } : null,
        latestSettlement: await latestSettlementForUser(client, identity.id),
        estimatedProfit: hasActiveQuote ? {
          amountUsdGAtomic: row.quote_net_return_usdg_atomic!,
          currency: "USDG",
          amountUnit: "atomic",
          returnBps: String(row.quote_net_return_bps),
          expiresAt: row.quote_expires_at!.toISOString(),
          label: "ESTIMATE",
        } : null,
        opportunityAvailable: hasActiveQuote,
      });
    } catch {
      return json(503, { error: "PARTICIPANT_STATUS_TEMPORARILY_UNAVAILABLE" });
    } finally { client.release(); }
  };
}
