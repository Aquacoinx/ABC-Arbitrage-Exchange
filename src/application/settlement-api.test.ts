import test from "node:test";
import assert from "node:assert/strict";
import { createParticipantSettlementHandler } from "./settlement-api.js";
import type { SqlClient, SqlPool } from "./quote-issuer.js";
import type { createSettlementVerifier } from "./settlement-verifier.js";

const quoteId = "00000000-0000-4000-8000-000000000011";
const traderId = "00000000-0000-4000-8000-000000000001";
const queueId = "00000000-0000-4000-8000-000000000010";
const participant = "0x00000000000000000000000000000000000000ab";
const buyHash = "0x" + "11".repeat(32);
const transferHash = "0x" + "22".repeat(32);
const payoutHash = "0x" + "33".repeat(32);
const settlementId = "00000000-0000-4000-8000-000000000099";
const intentId = "00000000-0000-4000-8000-000000000088";

function fixture(verifiedEvidence = true, pendingPayout = false, journaledExecution = true) {
  const issuedAt = new Date(Date.now() - 5_000);
  const expiresAt = new Date(Date.now() + 60_000);
  const state = {
    quoteStatus: pendingPayout ? "ACCEPTED" : "ISSUED",
    reservationStatus: "ACTIVE",
    intentStatus: pendingPayout ? "AWAITING_TREASURY_PAYOUT" : null as string | null,
    intent: pendingPayout ? { id: intentId } as Record<string, unknown> : null as Record<string, unknown> | null,
    settlement: null as Record<string, unknown> | null,
  };
  const quote = () => ({
    trader_id: traderId, wallet_address: participant, quote_id: quoteId, queue_entry_id: queueId,
    quote_status: state.quoteStatus, purchase_cost_usdg_atomic: "10000000",
    buyback_amount_usdg_atomic: "10200000", abc_quantity_atomic: "100",
    issued_at: issuedAt, expires_at: expiresAt,
    reservation_status: state.reservationStatus,
  });
  const intent = () => state.intent ? {
    id: intentId, quote_id: quoteId, trader_id: traderId, participant_wallet: participant,
    participant_buy_tx_hash: buyHash, participant_buy_swap_log_index: 1,
    participant_buy_abc_log_index: 3, participant_buy_usdg_log_indices: [4],
    participant_transfer_tx_hash: transferHash, participant_transfer_log_index: 5,
    actual_purchase_cost_usdg_atomic: "10000000", actual_abc_acquired_atomic: "110",
    actual_abc_transferred_atomic: "100", participant_buy_gas_cost_wei: "1",
    participant_transfer_gas_cost_wei: "1", participant_buy_execution_cost_usdg_atomic: "1000",
    participant_transfer_execution_cost_usdg_atomic: "1000", participant_buy_block_number: "16",
    participant_transfer_block_number: "17", status: state.intentStatus,
  } : null;
  const pool: SqlPool = {
    connect: async () => {
      const client: SqlClient = {
        query: async <Row = Record<string, unknown>>(sql: string, values: readonly unknown[] = []) => {
          let rows: unknown[] = [];
          let rowCount: number | null = 0;
          if (sql.includes("FROM abc_private.execution_receipt_reconciliations")) {
            rows = [{ journaled: journaledExecution, verified: verifiedEvidence }]; rowCount = 1;
          } else if (sql.includes("FROM abc_private.traders t") && sql.includes("JOIN abc_private.quotes q")) {
            rows = [quote()]; rowCount = 1;
          } else if (sql.includes("FROM abc_private.settlement_intents") && sql.startsWith("SELECT id, quote_id")) {
            rows = intent() ? [intent()!] : []; rowCount = rows.length;
          } else if (sql.includes("FOR UPDATE OF q, qr")) {
            rows = [{ status: state.quoteStatus, expires_at: expiresAt, reservation_status: state.reservationStatus }]; rowCount = 1;
          } else if (sql.startsWith("INSERT INTO abc_private.settlement_intents")) {
            state.intentStatus = "AWAITING_TREASURY_PAYOUT";
            state.intent = { id: intentId };
            rows = [{ id: intentId }]; rowCount = 1;
          } else if (sql.startsWith("UPDATE abc_private.quotes SET status='ACCEPTED'")) {
            state.quoteStatus = "ACCEPTED"; rowCount = 1;
          } else if (sql.includes("FROM abc_private.settlements s") && sql.includes("JOIN abc_private.quotes q")) {
            rows = [{
              settlement_id: settlementId, quote_id: quoteId, trader_id: traderId,
              referrer_trader_id: null, finalized: true, quote_status: "SETTLED",
              project_paid_usdg_atomic: "10200000", buyback_amount_usdg_atomic: "10200000",
              purchase_cost_usdg_atomic: "10000000", execution_costs_usdg_atomic: "3000",
            }]; rowCount = 1;
          } else if (sql.includes("SELECT q.status AS quote_status")) {
            rows = [{
              quote_status: state.quoteStatus, buyback_amount_usdg_atomic: "10200000",
              queue_entry_id: queueId, trader_id: traderId, intent_status: state.intentStatus,
              reservation_status: state.reservationStatus, buyback_committed_usdg: "10200000",
            }]; rowCount = 1;
          } else if (sql.startsWith("INSERT INTO abc_private.settlements")) {
            state.settlement = { id: settlementId, transaction_hash: payoutHash };
            rows = [{ id: settlementId }]; rowCount = 1;
          } else if (sql.startsWith("UPDATE abc_private.settlement_intents")) {
            state.intentStatus = "SETTLED"; rowCount = 1;
          } else if (sql.startsWith("UPDATE abc_private.quotes SET status='SETTLED'")) {
            state.quoteStatus = "SETTLED"; rowCount = 1;
          } else if (sql.startsWith("UPDATE abc_private.quote_reservations")) {
            state.reservationStatus = "CONSUMED"; rowCount = 1;
          } else if (sql.startsWith("UPDATE abc_private.treasury_state")) {
            rowCount = 1;
          } else if (sql.startsWith("UPDATE abc_private.queue_entries")) {
            rowCount = 1;
          } else if (sql.startsWith("SELECT id,transaction_hash")) {
            rows = state.settlement ? [{
              id: settlementId, transaction_hash: payoutHash,
              realized_return_usdg_atomic: "197000", realized_return_bps: 197,
            }] : [];
            rowCount = rows.length;
          } else if (sql.startsWith("BEGIN") || sql === "COMMIT" || sql === "ROLLBACK" || sql.startsWith("INSERT INTO abc_private.treasury_ledger")) {
            rowCount = 1;
          }
          return { rows: rows as Row[], rowCount };
        },
        release: () => {},
      };
      return client;
    },
  };
  const verifier = {
    verifyParticipantLegs: async (input: { buyTxHash: string; transferTxHash: string }) => ({
      buyTxHash: input.buyTxHash, buySwapLogIndex: 1, buyAbcLogIndex: 3, buyUsdGLogIndices: [4],
      transferTxHash: input.transferTxHash, transferLogIndex: 5,
      actualPurchaseCostUsdGAtomic: 10_000_000n, actualAbcAcquiredAtomic: 110n,
      actualAbcTransferredAtomic: 100n, buyGasCostWei: 1n, transferGasCostWei: 1n,
      buyExecutionCostUsdGAtomic: 1_000n, transferExecutionCostUsdGAtomic: 1_000n,
      buyBlockNumber: 16n, transferBlockNumber: 17n,
      buyBlockTimestamp: Math.floor(Date.now() / 1000) - 1,
      transferBlockTimestamp: Math.floor(Date.now() / 1000),
    }),
    verifyTreasuryPayout: async (input: { payoutTxHash: string }) => ({
      payoutTxHash: input.payoutTxHash, payoutLogIndex: 6,
      payoutAmountUsdGAtomic: 10_200_000n, payoutGasCostWei: 1n,
      payoutExecutionCostUsdGAtomic: 1_000n, payoutBlockNumber: 18n,
      payoutBlockTimestamp: Math.floor(Date.now() / 1000) + 1,
    }),
  } as unknown as ReturnType<typeof createSettlementVerifier>;
  return { state, pool, verifier };
}

function request(body: Record<string, unknown>) {
  return new Request("https://local.test/api/participant/settlement", {
    method: "POST",
    headers: { authorization: "Bearer valid", "content-type": "application/json" },
    body: JSON.stringify({ quoteId, ...body }),
  });
}

test("requires an authenticated session and configured read-only verifier", async () => {
  const { pool, verifier } = fixture();
  const handler = createParticipantSettlementHandler({
    pool, verifyAccessToken: async () => null, verifier,
  });
  assert.equal((await handler(request({ participantBuyTxHash: buyHash, participantTransferTxHash: transferHash }))).status, 401);
  const unavailable = createParticipantSettlementHandler({
    pool, verifyAccessToken: async () => ({ id: traderId }), verifier: null,
  });
  assert.equal((await unavailable(request({ participantBuyTxHash: buyHash, participantTransferTxHash: transferHash }))).status, 503);
});

test("accepts finalized participant legs, then finalizes only after verified manual treasury payout", async () => {
  const { state, pool, verifier } = fixture();
  const handler = createParticipantSettlementHandler({
    pool, verifyAccessToken: async () => ({ id: traderId }), verifier,
  });
  const first = await handler(request({ participantBuyTxHash: buyHash, participantTransferTxHash: transferHash }));
  const firstBody = await first.json() as Record<string, unknown>;
  assert.equal(first.status, 200);
  assert.equal(firstBody.status, "AWAITING_TREASURY_PAYOUT");
  assert.equal(firstBody.settlementIntentId, intentId);
  assert.equal(state.quoteStatus, "ACCEPTED");
  assert.equal(state.intentStatus, "AWAITING_TREASURY_PAYOUT");

  const second = await handler(request({ treasuryPayoutTxHash: payoutHash }));
  const secondBody = await second.json() as Record<string, any>;
  assert.equal(second.status, 200);
  assert.equal(secondBody.status, "SETTLED");
  assert.equal(secondBody.settlementId, settlementId);
  assert.equal(secondBody.realizedReturnUsdGAtomic, "197000");
  assert.equal(secondBody.realizedReturnBps, "197");
  assert.equal(secondBody.referralReward.accrued, false);
  assert.equal(state.quoteStatus, "SETTLED");
  assert.equal(state.reservationStatus, "CONSUMED");
  assert.equal(state.intentStatus, "SETTLED");
});

test("refuses payout settlement until execution receipt reconciliation is persisted", async () => {
  const { pool, verifier } = fixture(false, true);
  const handler = createParticipantSettlementHandler({
    pool, verifyAccessToken: async () => ({ id: traderId }), verifier,
  });
  const response = await handler(request({ treasuryPayoutTxHash: payoutHash }));
  const body = await response.json() as { error: string };
  assert.equal(response.status, 409);
  assert.equal(body.error, "FINALIZED_EXECUTION_RECEIPT_EVIDENCE_REQUIRED");
});

test("allows a manually submitted payout only through the independent settlement verifier", async () => {
  const { pool, verifier, state } = fixture(false, true, false);
  const handler = createParticipantSettlementHandler({
    pool, verifyAccessToken: async () => ({ id: traderId }), verifier,
  });
  const response = await handler(request({ treasuryPayoutTxHash: payoutHash }));
  assert.equal(response.status, 200);
  assert.equal(state.quoteStatus, "SETTLED");
});
