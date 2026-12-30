import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { Pool } from "pg";
import { createTreasurySettlementOperatorHandler } from "./settlement-api.js";
import { ABC_PONS_V4_MARKET } from "./abc-pons-v4-market.js";
type TestVerifier = NonNullable<Parameters<typeof createTreasurySettlementOperatorHandler>[0]["verifier"]>;

const pool = new Pool({
  host: process.env.PGHOST ?? "localhost",
  port: Number(process.env.PGPORT ?? 5432),
  user: process.env.PGUSER ?? "abc_test",
  password: process.env.PGPASSWORD ?? "abc_test",
  database: process.env.PGDATABASE ?? "abc_test",
  max: 4,
});

test.after(async () => { await pool.end(); });

const hash = () => "0x" + randomBytes(32).toString("hex");

test("participant cycle payout finalization writes immutable settlement evidence and exact treasury ledger records", async () => {
  const cycleId = randomUUID();
  const participantWallet = "0x" + randomBytes(20).toString("hex");
  const operatorAuthId = randomUUID();
  const purchaseTxHash = hash();
  const returnTxHash = hash();
  const payoutTxHash = hash();
  const journalId = randomUUID();
  const idempotencyKey = `abc-payout:${cycleId}:test-${randomUUID()}`;
  const principal = 50_000_000n;
  const additionalReturn = 1_325_000n;
  const payoutAmount = principal + additionalReturn;
  const executionReserve = 100_000n;
  const reserved = payoutAmount + executionReserve;
  const purchaseExecutionCost = 10_000n;
  const returnExecutionCost = 10_000n;
  const payoutExecutionCost = 30_000n;
  const actualSpent = payoutAmount + payoutExecutionCost;
  const expectedTransferData = "0xa9059cbb" +
    participantWallet.slice(2).padStart(64, "0") +
    payoutAmount.toString(16).padStart(64, "0");

  const treasuryBefore = await pool.query<{
    creator_fees_received_usdg: string;
    buyback_available_usdg: string;
    buyback_committed_usdg: string;
    buyback_spent_usdg: string;
    operations_retained_usdg: string;
    buyback_accrued_committed_usdg: string;
    buyback_accrued_spent_usdg: string;
  }>(
    `SELECT creator_fees_received_usdg::text,buyback_available_usdg::text,
            buyback_committed_usdg::text,buyback_spent_usdg::text,
            operations_retained_usdg::text,buyback_accrued_committed_usdg::text,
            buyback_accrued_spent_usdg::text
       FROM abc_private.treasury_state WHERE singleton=true`,
  );
  const originalTreasury = treasuryBefore.rows[0];
  assert.ok(originalTreasury, "treasury singleton must exist");

  let participantTraderId: string | null = null;
  let referrerTraderId: string | null = null;
  let operatorTraderId: string | null = null;
  try {
    const referrer = await pool.query<{ id: string }>(
      "INSERT INTO abc_private.traders(wallet_address) VALUES ($1) RETURNING id",
      ["0x" + randomBytes(20).toString("hex")],
    );
    referrerTraderId = referrer.rows[0]!.id;
    const participant = await pool.query<{ id: string }>(
      "INSERT INTO abc_private.traders(wallet_address,referred_by_trader_id) VALUES ($1,$2) RETURNING id",
      [participantWallet, referrerTraderId],
    );
    participantTraderId = participant.rows[0]!.id;
    const operator = await pool.query<{ id: string }>(
      "INSERT INTO abc_private.traders(auth_user_id,wallet_address,status) VALUES ($1,$2,'ACTIVE') RETURNING id",
      [operatorAuthId, ABC_PONS_V4_MARKET.centralWallet.toLowerCase()],
    );
    operatorTraderId = operator.rows[0]!.id;

    await pool.query(
      `UPDATE abc_private.treasury_state
          SET creator_fees_received_usdg=65000000,
              buyback_available_usdg=575000,
              buyback_committed_usdg=0,
              buyback_spent_usdg=0,
              operations_retained_usdg=13000000,
              buyback_accrued_committed_usdg=$1,
              buyback_accrued_spent_usdg=0,
              updated_at=clock_timestamp()
        WHERE singleton=true`,
      [reserved.toString()],
    );

    await pool.query(
      `INSERT INTO abc_private.treasury_ledger
         (journal_id,account,delta_usdg_atomic,event_type,reference_id,idempotency_key)
       VALUES ($1,'BUYBACK_ACCRUED_COMMITTED',$2,'QUOTE_RESERVATION',$3,$4)`,
      [randomUUID(),reserved.toString(),cycleId,`cycle-reserve:${cycleId}:fixture`],
    );

    const purchasedAt = new Date(Date.now() - 3 * 60 * 60 * 1_000);
    const holdEligibleAt = new Date(purchasedAt.getTime() + 60 * 60 * 1_000);
    const returnedAt = new Date(Date.now() - 60 * 60 * 1_000);
    const payoutQueuedAt = returnedAt;
    const estimatedPayoutAt = new Date(Date.now() + 5 * 60 * 60 * 1_000);
    await pool.query(
      `INSERT INTO abc_private.participant_cycles (
         id,trader_id,wallet_address,status,
         purchase_tx_hash,purchase_block_number,purchase_block_timestamp,
         purchase_swap_log_index,purchase_abc_log_index,purchase_usdg_log_indices,
         purchase_cost_usdg_atomic,abc_acquired_atomic,purchase_gas_cost_wei,
         purchase_execution_cost_usdg_atomic,hold_eligible_at,
         selected_wait_band,estimated_settlement_wait_ms,return_bps,
         additional_return_usdg_atomic,total_payout_usdg_atomic,
         execution_cost_reserve_usdg_atomic,reserved_usdg_atomic,quote_evidence,
         return_tx_hash,return_log_index,abc_returned_atomic,return_block_number,
         return_block_timestamp,return_gas_cost_wei,return_execution_cost_usdg_atomic,
         payout_queue_entered_at,estimated_payout_at
       ) VALUES (
         $1,$2,$3,'PAYOUT_QUEUED',
         $4,100,$5,0,0,'{}',
         $6,1000000000000000000,1000000,$7,$8,
         '6_12_HOURS',21600000,265,$9,$10,$11,$12,
         '{"source":"postgres-cycle-settlement-test"}'::jsonb,
         $13,0,1000000000000000000,200,$14,1000000,$15,$16,$17
       )`,
      [
        cycleId, participantTraderId, participantWallet,
        purchaseTxHash, purchasedAt, principal.toString(),
        purchaseExecutionCost.toString(), holdEligibleAt,
        additionalReturn.toString(), payoutAmount.toString(),
        executionReserve.toString(), reserved.toString(),
        returnTxHash, returnedAt, returnExecutionCost.toString(),
        payoutQueuedAt, estimatedPayoutAt,
      ],
    );

    const requestPayload = {
      chainId: 4663,
      to: ABC_PONS_V4_MARKET.quoteAssetAddress,
      data: expectedTransferData,
      valueWei: "0",
      gasLimit: "65000",
      maxFeePerGasWei: "1000000000",
      nonce: "1",
      amountUsdGAtomic: payoutAmount.toString(),
      expiresAtMs: Date.now() + 60_000,
      idempotencyKey,
    };
    await pool.query(
      `INSERT INTO abc_private.execution_journal
         (id,idempotency_key,request_hash,status,transaction_hash,submitted_at,request_payload)
       VALUES ($1,$2,$3,'SUBMITTED',$4,clock_timestamp(),$5::jsonb)`,
      [journalId,idempotencyKey,"a".repeat(64),payoutTxHash,JSON.stringify(requestPayload)],
    );
    await pool.query(
      `INSERT INTO abc_private.execution_receipt_reconciliations
         (execution_journal_id,transaction_hash,receipt_evidence)
       VALUES ($1,$2,$3::jsonb)`,
      [journalId,payoutTxHash,JSON.stringify({
        status:"FINALIZED_SUCCESS",transactionHash:payoutTxHash,chainId:"4663",
      })],
    );

    const verifier = {
      verifyTreasuryPayout: async (input: {
        participantWallet: string;
        minimumBlockNumber: bigint;
        participantTransferTxHash: string;
        buybackAmountUsdGAtomic: bigint;
        payoutTxHash: string;
      }) => {
        assert.equal(input.participantWallet, participantWallet);
        assert.equal(input.minimumBlockNumber, 200n);
        assert.equal(input.participantTransferTxHash, returnTxHash);
        assert.equal(input.buybackAmountUsdGAtomic, payoutAmount);
        assert.equal(input.payoutTxHash, payoutTxHash);
        return {
          payoutTxHash, payoutLogIndex: 8, payoutAmountUsdGAtomic: payoutAmount,
          payoutGasCostWei: 1n, payoutExecutionCostUsdGAtomic: payoutExecutionCost,
          payoutBlockNumber: 201n, payoutBlockTimestamp: Math.floor(Date.now() / 1_000),
        };
      },
    } as unknown as TestVerifier;
    const handler = createTreasurySettlementOperatorHandler({
      pool, verifier, rpc: null,
      verifyIdentity: async (token) => token === "cycle-test-operator"
        ? { id: operatorAuthId, walletAddress: ABC_PONS_V4_MARKET.centralWallet }
        : null,
    });
    const request = () => new Request("https://abc.test/api/treasury/settlements", {
      method: "POST",
      headers: { authorization: "Bearer cycle-test-operator", "content-type": "application/json" },
      body: JSON.stringify({ quoteId: cycleId, payoutTxHash }),
    });

    const response = await handler(request());
    const body = await response.json() as Record<string, unknown>;
    assert.equal(response.status, 200);
    assert.equal(body.status, "SETTLED");
    assert.equal(body.cycleId, cycleId);
    assert.equal(body.payoutAmountUsdGAtomic, payoutAmount.toString());
    assert.equal(body.actualSpentUsdGAtomic, actualSpent.toString());
    assert.equal(body.realizedReturnUsdGAtomic, "1275000");
    assert.equal(body.realizedReturnBps, 255);
    const referralReward = body.referralReward as Record<string, unknown>;
    assert.equal(referralReward.accrued, true);
    assert.equal(referralReward.rewardUsdGAtomic, "127500");
    const savedReferral = await pool.query<{ reward_count: string; ledger_total: string }>(
      `SELECT
         (SELECT count(*)::text FROM abc_private.referral_rewards WHERE participant_cycle_id=$1) AS reward_count,
         (SELECT COALESCE(sum(delta_usdg_atomic),0)::text FROM abc_private.referral_ledger WHERE referrer_trader_id=$2) AS ledger_total`,
      [cycleId, referrerTraderId],
    );
    assert.equal(savedReferral.rows[0]?.reward_count, "1");
    assert.equal(savedReferral.rows[0]?.ledger_total, "127500");

    const savedCycle = await pool.query<{
      status: string; payout_tx_hash: string; actual_payout_usdg_atomic: string;
      actual_payout_execution_cost_usdg_atomic: string; reserved_usdg_atomic: string | null;
      settled_at: Date | null;
    }>(
      `SELECT status,payout_tx_hash,actual_payout_usdg_atomic::text,
              actual_payout_execution_cost_usdg_atomic::text,reserved_usdg_atomic::text,settled_at
         FROM abc_private.participant_cycles WHERE id=$1`,
      [cycleId],
    );
    assert.equal(savedCycle.rows[0]?.status, "SETTLED");
    assert.equal(savedCycle.rows[0]?.payout_tx_hash, payoutTxHash);
    assert.equal(savedCycle.rows[0]?.actual_payout_usdg_atomic, payoutAmount.toString());
    assert.equal(savedCycle.rows[0]?.actual_payout_execution_cost_usdg_atomic, payoutExecutionCost.toString());
    assert.equal(savedCycle.rows[0]?.reserved_usdg_atomic, null);
    assert.ok(savedCycle.rows[0]?.settled_at);

    const treasuryAfter = await pool.query<{
      creator_fees_received_usdg: string; operations_retained_usdg: string;
      buyback_available_usdg: string; buyback_committed_usdg: string; buyback_spent_usdg: string;
      buyback_accrued_committed_usdg: string; buyback_accrued_spent_usdg: string;
    }>(
      `SELECT creator_fees_received_usdg::text,operations_retained_usdg::text,
              buyback_available_usdg::text,buyback_committed_usdg::text,buyback_spent_usdg::text,
              buyback_accrued_committed_usdg::text,buyback_accrued_spent_usdg::text
         FROM abc_private.treasury_state WHERE singleton=true`,
    );
    assert.equal(treasuryAfter.rows[0]?.creator_fees_received_usdg, "65000000");
    assert.equal(treasuryAfter.rows[0]?.operations_retained_usdg, "13000000");
    assert.equal(treasuryAfter.rows[0]?.buyback_available_usdg, "575000");
    assert.equal(treasuryAfter.rows[0]?.buyback_committed_usdg, "0");
    assert.equal(treasuryAfter.rows[0]?.buyback_spent_usdg, "0");
    assert.equal(treasuryAfter.rows[0]?.buyback_accrued_committed_usdg, "0");
    assert.equal(treasuryAfter.rows[0]?.buyback_accrued_spent_usdg, actualSpent.toString());

    const ledger = await pool.query<{ account: string; delta_usdg_atomic: string }>(
      `SELECT account,delta_usdg_atomic::text FROM abc_private.treasury_ledger
        WHERE reference_id=$1 ORDER BY account`,
      [cycleId],
    );
    assert.equal(ledger.rows.length, 3);
    assert.deepEqual(
      ledger.rows.map((row) => [row.account,row.delta_usdg_atomic]).sort((a,b) => a[0].localeCompare(b[0]) || (BigInt(a[1]) < BigInt(b[1]) ? -1 : BigInt(a[1]) > BigInt(b[1]) ? 1 : 0)),
      [
        ["BUYBACK_ACCRUED_COMMITTED",reserved.toString()],
        ["BUYBACK_ACCRUED_COMMITTED",(-reserved).toString()],
        ["BUYBACK_ACCRUED_SPENT",actualSpent.toString()],
      ],
    );

    await assert.rejects(
      pool.query("UPDATE abc_private.execution_journal SET request_payload='{}'::jsonb WHERE id=$1",[journalId]),
      /immutable/,
    );
    await assert.rejects(
      pool.query("UPDATE abc_private.execution_receipt_reconciliations SET receipt_evidence='{}'::jsonb WHERE execution_journal_id=$1",[journalId]),
      /immutable/,
    );

    const repeated = await handler(request());
    const repeatedBody = await repeated.json() as Record<string, unknown>;
    assert.equal(repeated.status, 200);
    assert.equal(repeatedBody.status, "SETTLED");
    const repeatedReferral = repeatedBody.referralReward as Record<string, unknown>;
    assert.equal(repeatedReferral.accrued, false);
    const referralCountAfterRetry = await pool.query<{ count: string }>(
      "SELECT count(*)::text AS count FROM abc_private.referral_rewards WHERE participant_cycle_id=$1",
      [cycleId],
    );
    assert.equal(referralCountAfterRetry.rows[0]?.count, "1");
    const ledgerAfterRetry = await pool.query<{ count: string }>(
      "SELECT count(*)::text AS count FROM abc_private.treasury_ledger WHERE reference_id=$1",
      [cycleId],
    );
    assert.equal(ledgerAfterRetry.rows[0]?.count, "3");

    const conflicting = await handler(new Request("https://abc.test/api/treasury/settlements", {
      method: "POST",
      headers: { authorization: "Bearer cycle-test-operator", "content-type": "application/json" },
      body: JSON.stringify({ quoteId: cycleId, payoutTxHash: hash() }),
    }));
    assert.equal(conflicting.status, 409);
  } finally {
    await pool.query("DELETE FROM abc_private.execution_receipt_reconciliations WHERE execution_journal_id=$1",[journalId]).catch(()=>{});
    await pool.query("DELETE FROM abc_private.execution_journal WHERE id=$1",[journalId]).catch(()=>{});
    await pool.query("DELETE FROM abc_private.treasury_ledger WHERE reference_id=$1",[cycleId]).catch(()=>{});
    await pool.query("DELETE FROM abc_private.referral_ledger WHERE referrer_trader_id=$1",[referrerTraderId]).catch(()=>{});
    await pool.query("DELETE FROM abc_private.referral_rewards WHERE participant_cycle_id=$1",[cycleId]).catch(()=>{});
    await pool.query("DELETE FROM abc_private.participant_cycles WHERE id=$1",[cycleId]).catch(()=>{});
    if (participantTraderId) await pool.query("DELETE FROM abc_private.traders WHERE id=$1",[participantTraderId]).catch(()=>{});
    if (referrerTraderId) await pool.query("DELETE FROM abc_private.traders WHERE id=$1",[referrerTraderId]).catch(()=>{});
    if (operatorTraderId) await pool.query("DELETE FROM abc_private.traders WHERE id=$1",[operatorTraderId]).catch(()=>{});
    await pool.query(
      `UPDATE abc_private.treasury_state
          SET creator_fees_received_usdg=$1,buyback_available_usdg=$2,
              buyback_committed_usdg=$3,buyback_spent_usdg=$4,
              operations_retained_usdg=$5,buyback_accrued_committed_usdg=$6,
              buyback_accrued_spent_usdg=$7,updated_at=clock_timestamp()
        WHERE singleton=true`,
      [
        originalTreasury.creator_fees_received_usdg,originalTreasury.buyback_available_usdg,
        originalTreasury.buyback_committed_usdg,originalTreasury.buyback_spent_usdg,
        originalTreasury.operations_retained_usdg,originalTreasury.buyback_accrued_committed_usdg,
        originalTreasury.buyback_accrued_spent_usdg,
      ],
    );
  }
});
