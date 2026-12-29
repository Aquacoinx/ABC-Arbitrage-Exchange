import test from "node:test";
import assert from "node:assert/strict";
import { createTreasurySettlementOperatorHandler } from "./settlement-api.js";
import type { SqlClient, SqlPool } from "./quote-issuer.js";
import type { createSettlementVerifier } from "./settlement-verifier.js";
import { ABC_PONS_V4_MARKET } from "./abc-pons-v4-market.js";

const traderId = "00000000-0000-4000-8000-000000000001";
const cycleId = "00000000-0000-4000-8000-000000000002";
const wallet = "0x00000000000000000000000000000000000000ab";
const payoutHash = "0x" + "77".repeat(32);
const returnHash = "0x" + "66".repeat(32);
const purchaseHash = "0x" + "55".repeat(32);

function cycleRow(status = "PAYOUT_QUEUED") {
  const cancelled = status === "CANCEL_PENDING";
  const principal = 50_000_000n;
  const total = cancelled ? principal : 51_100_000n;
  const reserve = total + 100_000n;
  return {
    id: cycleId, trader_id: traderId, wallet_address: wallet, status,
    purchase_cost_usdg_atomic: principal.toString(),
    total_payout_usdg_atomic: total.toString(),
    abc_acquired_atomic: "1000000000000000000",
    abc_returned_atomic: "1000000000000000000",
    return_tx_hash: returnHash, return_block_number: "200",
    reserved_usdg_atomic: reserve.toString(), payout_tx_hash: null,
    purchase_execution_cost_usdg_atomic: "10000",
    return_execution_cost_usdg_atomic: "10000",
  };
}

function fakePool(status: string, treasuryValues: unknown[][], payloadMatches = true) {
  const queries: string[] = [];
  const pool: SqlPool = {
    connect: async () => {
      const client: SqlClient = {
        query: async <Row = Record<string, unknown>>(sql: string, values: readonly unknown[] = []) => {
          queries.push(sql);
          if (sql.includes("FROM abc_private.traders") && sql.includes("lower(wallet_address)")) {
            return { rows: [{ allowed: 1 }] as Row[], rowCount: 1 };
          }
          if (sql.includes("FROM abc_private.execution_journal")) {
            const amount = status === "CANCEL_PENDING" ? "50000000" : "51100000";
            const expectedData = "0xa9059cbb" +
              wallet.slice(2).toLowerCase().padStart(64, "0") +
              BigInt(amount).toString(16).padStart(64, "0");
            assert.ok(sql.includes("request_payload->>'chainId'"));
            assert.ok(sql.includes("request_payload->>'idempotencyKey'"));
            assert.equal(values[1], cycleId);
            assert.equal(values[2], ABC_PONS_V4_MARKET.quoteAssetAddress);
            assert.equal(values[3], expectedData);
            assert.equal(values[4], amount);
            return { rows: [{ journaled: payloadMatches, verified: payloadMatches }] as Row[], rowCount: 1 };
          }
          if (sql.includes("FROM abc_private.participant_cycles c")) {
            return { rows: [cycleRow(status)] as Row[], rowCount: 1 };
          }
          if (sql.includes("FROM abc_private.participant_cycles WHERE id=$1")) {
            return { rows: [cycleRow(status)] as Row[], rowCount: 1 };
          }
          if (sql.includes("UPDATE abc_private.treasury_state")) {
            treasuryValues.push([...values]);
            return { rows: [{ singleton: true }] as Row[], rowCount: 1 };
          }
          if (sql.includes("UPDATE abc_private.participant_cycles")) {
            return { rows: [{ id: cycleId }] as Row[], rowCount: 1 };
          }
          return { rows: [] as Row[], rowCount: 1 };
        },
        release: () => {},
      };
      return client;
    },
  };
  return { pool, queries };
}

function makeRequest() {
  return new Request("https://abc.test/api/treasury/settlements", {
    method: "POST",
    headers: { authorization: "Bearer central", "content-type": "application/json" },
    body: JSON.stringify({ quoteId: cycleId, payoutTxHash: payoutHash }),
  });
}

function verifier() {
  return {
    verifyParticipantPurchase: async () => { throw new Error("not used"); },
    verifyParticipantReturn: async () => { throw new Error("not used"); },
    verifyParticipantLegs: async () => { throw new Error("not used"); },
    verifyTreasuryPayout: async (input: {
      participantWallet: string; minimumBlockNumber: bigint;
      participantTransferTxHash: string; buybackAmountUsdGAtomic: bigint; payoutTxHash: string;
    }) => {
      assert.equal(input.participantWallet, wallet);
      assert.equal(input.minimumBlockNumber, 200n);
      assert.equal(input.participantTransferTxHash, returnHash);
      assert.equal(input.payoutTxHash, payoutHash);
      return {
        payoutTxHash: payoutHash, payoutLogIndex: 8,
        payoutAmountUsdGAtomic: input.buybackAmountUsdGAtomic,
        payoutGasCostWei: 1n, payoutExecutionCostUsdGAtomic: 30_000n,
        payoutBlockNumber: 201n, payoutBlockTimestamp: 1_900_000_000,
      };
    },
  } as unknown as ReturnType<typeof createSettlementVerifier>;
}

test("finalizes cycle payout exactly once and releases unused reserve to available buyback funds", async () => {
  const treasuryValues: unknown[][] = [];
  const { pool, queries } = fakePool("PAYOUT_QUEUED", treasuryValues);
  const handler = createTreasurySettlementOperatorHandler({
    pool, verifier: verifier(), rpc: null,
    verifyIdentity: async () => ({ id: traderId, walletAddress: ABC_PONS_V4_MARKET.centralWallet }),
  });
  const response = await handler(makeRequest());
  const body = await response.json() as Record<string, unknown>;
  assert.equal(response.status, 200);
  assert.equal(body.status, "SETTLED");
  assert.equal(body.realizedReturnUsdGAtomic, "1050000");
  assert.equal(body.realizedReturnBps, 210);
  assert.deepEqual(treasuryValues[0], ["51200000", "51130000", "70000"]);
  assert.ok(queries.some((sql) => sql.includes("UPDATE abc_private.participant_cycles")));
});

test("cancellation payout finalizes as principal-only and records zero additional return", async () => {
  const treasuryValues: unknown[][] = [];
  const { pool } = fakePool("CANCEL_PENDING", treasuryValues);
  const handler = createTreasurySettlementOperatorHandler({
    pool, verifier: verifier(), rpc: null,
    verifyIdentity: async () => ({ id: traderId, walletAddress: ABC_PONS_V4_MARKET.centralWallet }),
  });
  const response = await handler(makeRequest());
  const body = await response.json() as Record<string, unknown>;
  assert.equal(response.status, 200);
  assert.equal(body.status, "CANCELLED");
  assert.equal(body.payoutAmountUsdGAtomic, "50000000");
  assert.equal(body.realizedReturnUsdGAtomic, "0");
  assert.equal(body.realizedReturnBps, 0);
});


test("rejects a finalized payout receipt whose immutable execution payload belongs to different cycle terms", async () => {
  const treasuryValues: unknown[][] = [];
  const { pool } = fakePool("PAYOUT_QUEUED", treasuryValues, false);
  let verifierCalled = false;
  const payoutVerifier = {
    verifyParticipantPurchase: async () => { throw new Error("not used"); },
    verifyParticipantReturn: async () => { throw new Error("not used"); },
    verifyParticipantLegs: async () => { throw new Error("not used"); },
    verifyTreasuryPayout: async () => {
      verifierCalled = true;
      throw new Error("must not verify mismatched journal");
    },
  } as unknown as ReturnType<typeof createSettlementVerifier>;
  const handler = createTreasurySettlementOperatorHandler({
    pool, verifier: payoutVerifier, rpc: null,
    verifyIdentity: async () => ({ id: traderId, walletAddress: ABC_PONS_V4_MARKET.centralWallet }),
  });
  const response = await handler(makeRequest());
  const body = await response.json() as Record<string, unknown>;
  assert.equal(response.status, 409);
  assert.equal(body.error, "FINALIZED_EXECUTION_RECEIPT_EVIDENCE_REQUIRED");
  assert.equal(verifierCalled, false);
  assert.equal(treasuryValues.length, 0);
});
