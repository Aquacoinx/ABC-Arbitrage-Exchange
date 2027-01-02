import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { issuePersistentQuote } from "./quote-issuer.js";
import { createParticipantSettlementHandler, createTreasurySettlementOperatorHandler } from "./settlement-api.js";
import { ABC_PONS_V4_MARKET } from "./abc-pons-v4-market.js";
import { createSettlementVerifier } from "./settlement-verifier.js";
import { readTreasuryReconciliation } from "./treasury-audit.js";
import { releaseExpiredQuoteReservations } from "./quote-expiry-worker.js";

const pool = new Pool({
  host: process.env.PGHOST ?? "localhost",
  port: Number(process.env.PGPORT ?? 5432),
  user: process.env.PGUSER ?? "abc_test",
  password: process.env.PGPASSWORD ?? "abc_test",
  database: process.env.PGDATABASE ?? "abc_test",
  max: 4,
});
const wallet = "0x00000000000000000000000000000000000000ab";
const referrerWallet = "0x00000000000000000000000000000000000000ac";
const authUserId = "00000000-0000-4000-8000-000000000401";
const operatorUserId = "00000000-0000-4000-8000-000000000402";
const policy = {
  maxRolling24hUsdGAtomic: 100_000_000n,
  minimumNetReturnBps: 200n,
  maximumNetReturnBps: 500n,
  maximumQuoteTtlMs: 300_000,
};
const failedBuyHash = "0x" + "f".repeat(64);
const failedPayoutHash = "0x" + "e".repeat(64);
let actualCostsForNextSettlement = 3_000n;

const verifier: ReturnType<typeof createSettlementVerifier> = {
  async verifyParticipantPurchase() { throw new Error("not used by legacy settlement test"); },
  async verifyParticipantReturn() { throw new Error("not used by legacy settlement test"); },
  async verifyParticipantAbcDeposit() { throw new Error("not used by legacy settlement test"); },
      async verifyParticipantAbcSale() { throw new Error("not used by legacy settlement test"); },
  async verifyTreasuryAbcTransfer() { throw new Error("not used by legacy settlement test"); },
  async verifyTreasuryMarketBuyback() { throw new Error("not used by legacy settlement test"); },
  async verifyParticipantLegs(input) {
    if (input.buyTxHash === failedBuyHash) {
      throw new Error("Transaction did not succeed or receipt is incomplete");
    }
    const cost = actualCostsForNextSettlement;
    const buyCost = cost / 3n;
    const transferCost = cost / 3n;
    return {
      buyTxHash: input.buyTxHash,
      buySwapLogIndex: 1,
      buyAbcLogIndex: 2,
      buyUsdGLogIndices: [3],
      transferTxHash: input.transferTxHash,
      transferLogIndex: 4,
      actualPurchaseCostUsdGAtomic: input.quotePurchaseCostUsdGAtomic,
      actualAbcAcquiredAtomic: input.quoteAbcQuantityAtomic + 10n,
      actualAbcTransferredAtomic: input.quoteAbcQuantityAtomic,
      buyGasCostWei: 100n,
      transferGasCostWei: 200n,
      buyExecutionCostUsdGAtomic: buyCost,
      transferExecutionCostUsdGAtomic: transferCost,
      buyBlockNumber: 100n,
      transferBlockNumber: 100n,
      buyBlockTimestamp: Math.floor(input.quoteIssuedAtMs / 1000) + 1,
      transferBlockTimestamp: Math.floor(input.quoteIssuedAtMs / 1000) + 2,
    };
  },
  async verifyTreasuryPayout(input) {
    if (input.payoutTxHash === failedPayoutHash) {
      throw new Error("Transaction did not succeed or receipt is incomplete");
    }
    return {
      payoutTxHash: input.payoutTxHash,
      payoutLogIndex: 7,
      payoutAmountUsdGAtomic: input.buybackAmountUsdGAtomic,
      payoutGasCostWei: 300n,
      payoutExecutionCostUsdGAtomic: actualCostsForNextSettlement / 3n,
      payoutBlockNumber: 100n,
      payoutBlockTimestamp: Math.floor(Date.now() / 1000) + 3,
    };
  },
};

const handler = createParticipantSettlementHandler({
  pool,
  verifyAccessToken: async (token) => token === "abc-test-session" ? { id: authUserId } : null,
  verifier,
});
const operatorHandler = createTreasurySettlementOperatorHandler({
  pool,
  verifier,
  verifyIdentity: async token => token === "central-operator-session"
    ? { id: operatorUserId, walletAddress: ABC_PONS_V4_MARKET.centralWallet }
    : token === "abc-test-session" ? { id: authUserId, walletAddress: wallet } : null,
});
async function seedFinalizedExecutionReceipt(transactionHash: string) {
  const key = "test-receipt:" + transactionHash;
  const inserted = await pool.query<{ id: string }>(
    `INSERT INTO abc_private.execution_journal
       (idempotency_key,request_hash,status,transaction_hash,submitted_at)
     VALUES ($1,repeat('0',64),'SUBMITTED',$2,clock_timestamp())
     ON CONFLICT (idempotency_key) DO NOTHING
     RETURNING id`,
    [key, transactionHash],
  );
  const journal = inserted.rows[0] ?? (await pool.query<{ id: string }>(
    "SELECT id FROM abc_private.execution_journal WHERE idempotency_key=$1", [key],
  )).rows[0];
  if (!journal) throw new Error("Could not seed execution journal fixture");
  await pool.query(
    `INSERT INTO abc_private.execution_receipt_reconciliations
       (execution_journal_id,transaction_hash,receipt_evidence)
     VALUES ($1,$2,$3::jsonb)
     ON CONFLICT (execution_journal_id) DO NOTHING`,
    [journal.id, transactionHash, JSON.stringify({
      transactionHash: transactionHash.toLowerCase(), status: "FINALIZED_SUCCESS", chainId: 4663,
    })],
  );
}

function operatorRequest(method: "GET" | "POST", body?: Record<string, string>, token = "central-operator-session") {
  return new Request("https://abc.test/api/treasury/settlements", {
    method,
    headers: {
      authorization: "Bearer " + token,
      ...(body ? { "content-type": "application/json" } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
}

function request(body: Record<string, string>) {
  return new Request("https://abc.test/api/participant/settlement", {
    method: "POST",
    headers: { authorization: "Bearer abc-test-session", "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}
async function issueQuote(args: {
  traderId: string; queueEntryId: string; id: string; purchase: bigint; buyback: bigint; execution: bigint;
}) {
  return issuePersistentQuote(pool, {
    id: args.id, wallet, queueEntryId: args.queueEntryId,
    purchaseCostUsdG: args.purchase, buybackAmountUsdG: args.buyback,
    abcQuantityAtomic: 100n, executionCostsUsdG: args.execution,
    ttlMs: 300_000,
    analysisEvidence: { source: "settlement-e2e-ci-fixture", treasuryBalanceUsdGAtomic: "30000000" },
  }, policy);
}
async function createAnalysisQueue(traderId: string, key: string) {
  const result = await pool.query<{ id: string }>(
    `INSERT INTO abc_private.queue_entries
       (trader_id,status,waiting_period_ms,waiting_started_at,idempotency_key)
     VALUES ($1,'ANALYSIS',3600000,clock_timestamp()-interval '2 hours',$2)
     RETURNING id`,
    [traderId, key],
  );
  return result.rows[0]!.id;
}
async function settlementRequest(quoteId: string, buyHash: string, transferHash: string) {
  return handler(request({ quoteId, participantBuyTxHash: buyHash, participantTransferTxHash: transferHash }));
}
async function payoutRequest(quoteId: string, payoutHash: string) {
  return handler(request({ quoteId, treasuryPayoutTxHash: payoutHash }));
}

test("participant quote-to-settlement, retry safety, referral accrual and treasury reconciliation are atomic", async () => {
  await pool.query(`TRUNCATE abc_private.settlements, abc_private.settlement_intents,
    abc_private.referral_withdrawals, abc_private.referral_ledger, abc_private.referral_rewards,
    abc_private.treasury_ledger, abc_private.creator_fee_claim_receipts,
    abc_private.quote_reservations, abc_private.quotes,
    abc_private.creator_fee_receipts, abc_private.queue_entries,
    abc_private.traders RESTART IDENTITY CASCADE`);
  await pool.query(`UPDATE abc_private.treasury_state
    SET creator_fees_received_usdg = 20000000, buyback_available_usdg = 16000000,
        buyback_committed_usdg = 0, buyback_spent_usdg = 0, operations_retained_usdg = 4000000
    WHERE singleton = true`);

  const fee = await pool.query<{ id: string }>(
    `INSERT INTO abc_private.creator_fee_receipts
       (chain_id,transaction_hash,log_index,recipient_wallet,fee_bps,total_fee_bps,
        pons_protocol_fee_bps,gross_trade_usdg_atomic,amount_usdg_atomic,
        eligible_abc_trade,finalized,block_number)
     VALUES ('4663','0x${"d".repeat(64)}',0,'0x7d2fdbd9d99287c866f97fa161469ce828f52dfa',
             270,300,30,740740741,20000000,true,true,99)
     RETURNING id`,
  );
  const claim = await pool.query<{ id: string }>(
    `INSERT INTO abc_private.creator_fee_claim_receipts
       (chain_id,transaction_hash,log_index,recipient_wallet,amount_usdg_atomic,block_number,finalized)
     VALUES ('4663','0x${"c".repeat(64)}',2,'0x7d2fdbd9d99287c866f97fa161469ce828f52dfa',20000000,100,true)
     RETURNING id`,
  );
  const journal = randomUUID();
  await pool.query(
    `INSERT INTO abc_private.treasury_ledger
       (journal_id,account,delta_usdg_atomic,event_type,reference_id,idempotency_key)
     VALUES
       ($1,'CREATOR_FEES_RECEIVED',20000000,'CREATOR_FEE_RECEIPT',$2,'e2e:creator-fees'),
       ($1,'BUYBACK_AVAILABLE',16000000,'RESERVE_ALLOCATION',$3,'e2e:buyback-allocation'),
       ($1,'OPERATIONS_RETAINED',4000000,'RESERVE_ALLOCATION',$3,'e2e:operations-allocation')`,
    [journal, fee.rows[0]!.id, claim.rows[0]!.id],
  );

  const referrer = await pool.query<{ id: string }>(
    "INSERT INTO abc_private.traders(wallet_address) VALUES ($1) RETURNING id", [referrerWallet],
  );
  const trader = await pool.query<{ id: string }>(
    "INSERT INTO abc_private.traders(wallet_address,auth_user_id,referred_by_trader_id) VALUES ($1,$2,$3) RETURNING id",
    [wallet, authUserId, referrer.rows[0]!.id],
  );
  const traderId = trader.rows[0]!.id;
  await pool.query(
    "INSERT INTO abc_private.traders(wallet_address,auth_user_id) VALUES ($1,$2)",
    [ABC_PONS_V4_MARKET.centralWallet, operatorUserId],
  );

  // First settlement: profitable after actual execution costs, so 10% is accrued once.
  const queue1 = await createAnalysisQueue(traderId, "settlement-e2e-queue-1");
  const quote1Id = "00000000-0000-4000-8000-000000000411";
  await issueQuote({ traderId, queueEntryId: queue1, id: quote1Id, purchase: 10_000_000n, buyback: 10_300_000n, execution: 3_000n });
  const buy1 = "0x" + "1".repeat(64);
  const transfer1 = "0x" + "2".repeat(64);
  const payout1 = "0x" + "3".repeat(64);

  const accepted1 = await settlementRequest(quote1Id, buy1, transfer1);
  assert.equal(accepted1.status, 200);
  const acceptedBody1 = await accepted1.json() as { status: string; settlementIntentId: string };
  assert.equal(acceptedBody1.status, "AWAITING_TREASURY_PAYOUT");
  const duplicateLegs1 = await settlementRequest(quote1Id, buy1, transfer1);
  assert.equal(duplicateLegs1.status, 200);
  assert.equal((await duplicateLegs1.json() as { settlementIntentId: string }).settlementIntentId, acceptedBody1.settlementIntentId);
  const differentLegs1 = await settlementRequest(quote1Id, "0x" + "4".repeat(64), transfer1);
  assert.equal(differentLegs1.status, 409);

  actualCostsForNextSettlement = 3_000n;
  await seedFinalizedExecutionReceipt(payout1);
  const settled1 = await payoutRequest(quote1Id, payout1);
  assert.equal(settled1.status, 200);
  const settledBody1 = await settled1.json() as {
    status: string; realizedReturnUsdGAtomic: string;
    referralReward: { accrued: boolean; rewardUsdGAtomic: string };
  };
  assert.equal(settledBody1.status, "SETTLED");
  assert.equal(settledBody1.realizedReturnUsdGAtomic, "297000");
  assert.equal(settledBody1.referralReward.accrued, true);
  assert.equal(settledBody1.referralReward.rewardUsdGAtomic, "29700");

  const duplicatePayout1 = await payoutRequest(quote1Id, payout1);
  assert.equal(duplicatePayout1.status, 200);
  const differentPayout1 = await payoutRequest(quote1Id, "0x" + "9".repeat(64));
  assert.equal(differentPayout1.status, 409);

  // Second settlement: payout is delayed/reverted first. The ABC has already
  // arrived, so the treasury reservation must stay committed for a safe retry.
  const queue2 = await createAnalysisQueue(traderId, "settlement-e2e-queue-2");
  const quote2Id = "00000000-0000-4000-8000-000000000412";
  await issueQuote({ traderId, queueEntryId: queue2, id: quote2Id, purchase: 1_000_000n, buyback: 1_030_000n, execution: 3_000n });
  const buy2 = "0x" + "5".repeat(64);
  const transfer2 = "0x" + "6".repeat(64);
  actualCostsForNextSettlement = 42_000n;
  assert.equal((await settlementRequest(quote2Id, buy2, transfer2)).status, 200);
  const participantCannotViewOperatorQueue = await operatorHandler(operatorRequest("GET", undefined, "abc-test-session"));
  assert.equal(participantCannotViewOperatorQueue.status, 401);
  const pendingOperatorQueue = await operatorHandler(operatorRequest("GET"));
  assert.equal(pendingOperatorQueue.status, 200);
  const pendingBody = await pendingOperatorQueue.json() as {
    pending: Array<{ quoteId: string; participantWallet: string; buybackAmountUsdGAtomic: string; participantTransferTxHash: string }>;
  };
  assert.equal(pendingBody.pending.length, 1);
  assert.equal(pendingBody.pending[0]!.quoteId, quote2Id);
  assert.equal(pendingBody.pending[0]!.participantWallet, wallet);
  assert.equal(pendingBody.pending[0]!.buybackAmountUsdGAtomic, "1030000");
  assert.equal(pendingBody.pending[0]!.participantTransferTxHash, transfer2);
  const payoutWithoutReceiptEvidence = await operatorHandler(
    operatorRequest("POST", { quoteId: quote2Id, payoutTxHash: failedPayoutHash }),
  );
  assert.equal(payoutWithoutReceiptEvidence.status, 409);
  assert.equal((await payoutWithoutReceiptEvidence.json() as { error: string }).error,
    "PAYOUT_VERIFICATION_REJECTED");
  await seedFinalizedExecutionReceipt(failedPayoutHash);
  const journaledFailedPayout = await operatorHandler(
    operatorRequest("POST", { quoteId: quote2Id, payoutTxHash: failedPayoutHash }),
  );
  assert.equal(journaledFailedPayout.status, 409);
  assert.equal((await journaledFailedPayout.json() as { error: string }).error, "PAYOUT_VERIFICATION_REJECTED");
  const held = await pool.query<{ quote_status: string; reservation_status: string; committed: string }>(
    `SELECT q.status AS quote_status,qr.status AS reservation_status,
            ts.buyback_committed_usdg::text AS committed
       FROM abc_private.quotes q
       JOIN abc_private.quote_reservations qr ON qr.quote_id=q.id
       CROSS JOIN abc_private.treasury_state ts
      WHERE q.id=$1 AND ts.singleton=true`,
    [quote2Id],
  );
  assert.deepEqual(held.rows[0], {
    quote_status: "ACCEPTED", reservation_status: "ACTIVE", committed: "1030000",
  });

  // Actual realized return is negative after unexpectedly high execution costs:
  // settlement is honoured, but no referral reward is accrued.
  const operatorPayoutHash = "0x" + "7".repeat(64);
  await seedFinalizedExecutionReceipt(operatorPayoutHash);
  const settled2 = await operatorHandler(operatorRequest("POST", { quoteId: quote2Id, payoutTxHash: operatorPayoutHash }));
  assert.equal(settled2.status, 200);
  const settledBody2 = await settled2.json() as {
    realizedReturnUsdGAtomic: string; referralReward: { accrued: boolean };
  };
  assert.equal(settledBody2.realizedReturnUsdGAtomic, "-12000");
  assert.equal(settledBody2.referralReward.accrued, false);
  assert.equal((await operatorHandler(operatorRequest("GET")).then(r => r.json() as Promise<{pending: unknown[]}>)).pending.length, 0);
  assert.equal((await operatorHandler(operatorRequest("POST", { quoteId: quote2Id, payoutTxHash: operatorPayoutHash }))).status, 200);
  assert.equal((await operatorHandler(operatorRequest("POST", { quoteId: quote2Id, payoutTxHash: "0x" + "9".repeat(64) }))).status, 409);

  // Third quote: a failed participant buy creates no intent. After expiry plus
  // finality grace, its unused reserve is safely released.
  const queue3 = await createAnalysisQueue(traderId, "settlement-e2e-queue-3");
  const quote3Id = "00000000-0000-4000-8000-000000000413";
  await issueQuote({ traderId, queueEntryId: queue3, id: quote3Id, purchase: 1_000_000n, buyback: 1_030_000n, execution: 3_000n });
  const failedLeg = await settlementRequest(quote3Id, failedBuyHash, "0x" + "8".repeat(64));
  assert.equal(failedLeg.status, 503);
  const noIntent = await pool.query<{ intents: string; status: string }>(
    `SELECT (SELECT count(*) FROM abc_private.settlement_intents WHERE quote_id=$1)::text AS intents,
            status FROM abc_private.quotes WHERE id=$1`,
    [quote3Id],
  );
  assert.deepEqual(noIntent.rows[0], { intents: "0", status: "ISSUED" });
  await pool.query(
    "UPDATE abc_private.quotes SET issued_at=clock_timestamp()-interval '25 minutes', expires_at=clock_timestamp()-interval '20 minutes' WHERE id=$1",
    [quote3Id],
  );
  const released = await releaseExpiredQuoteReservations(pool, 10);
  assert.deepEqual(released, { scanned: 1, released: [quote3Id] });

  const counts = await pool.query<{
    settlements: string; intents: string; rewards: string; rewardLedger: string;
    paid: string; committed: string; spent: string; available: string;
  }>(`SELECT
      (SELECT count(*) FROM abc_private.settlements)::text AS settlements,
      (SELECT count(*) FROM abc_private.settlement_intents)::text AS intents,
      (SELECT count(*) FROM abc_private.referral_rewards)::text AS rewards,
      (SELECT count(*) FROM abc_private.referral_ledger WHERE event_type='REWARD_ACCRUAL')::text AS "rewardLedger",
      creator_fees_received_usdg::text AS paid,
      buyback_committed_usdg::text AS committed,
      buyback_spent_usdg::text AS spent,
      buyback_available_usdg::text AS available
    FROM abc_private.treasury_state WHERE singleton=true`);
  assert.deepEqual(counts.rows[0], {
    settlements: "2", intents: "2", rewards: "1", rewardLedger: "1",
    paid: "20000000", committed: "0", spent: "11330000", available: "4670000",
  });

  const audit = await readTreasuryReconciliation(pool);
  assert.equal(audit.reconciled, true, JSON.stringify(audit, (_key, value) => typeof value === "bigint" ? value.toString() : value));
  assert.equal(audit.checks.inflowsMatchTreasuryBuckets, true);
  assert.equal(audit.checks.referralRewardsMatchLedger, true);
  assert.equal(audit.checks.settlementRecordsMatch, true);
});

test.after(async () => {
  await pool.end();
});
