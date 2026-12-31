import test from "node:test";
import assert from "node:assert/strict";
import { Pool } from "pg";
import { issuePersistentQuote } from "./quote-issuer.js";
import { advanceQueueEntryToAnalysis, cancelQueueEntry, enqueueQueueEntry, startNextQueueEntry } from "./queue-service.js";
import { readTreasuryReconciliation } from "./treasury-audit.js";
import { releaseExpiredQuoteReservation, releaseExpiredQuoteReservations } from "./quote-expiry-worker.js";
import { createTreasuryMaintenanceHandler } from "./treasury-maintenance-api.js";

const pool = new Pool({
  host: process.env.PGHOST ?? "localhost",
  port: Number(process.env.PGPORT ?? 5432),
  user: process.env.PGUSER ?? "abc_test",
  password: process.env.PGPASSWORD ?? "abc_test",
  database: process.env.PGDATABASE ?? "abc_test",
  max: 4,
});

const wallet = "0x00000000000000000000000000000000000000ab";
const policy = {
  maxRolling24hUsdGAtomic: 100n,
  minimumNetReturnBps: 200n,
  maximumNetReturnBps: 500n,
  maximumQuoteTtlMs: 10 * 60 * 1000,
};

test("persistent quote issuer reserves wallet allowance, treasury and ledger in PostgreSQL", async () => {
  await pool.query(`TRUNCATE abc_private.settlements, abc_private.treasury_ledger,
    abc_private.quote_reservations, abc_private.quotes,
    abc_private.creator_fee_receipts, abc_private.queue_entries,
    abc_private.traders RESTART IDENTITY CASCADE`);
  await pool.query(`UPDATE abc_private.treasury_state
    SET creator_fees_received_usdg = 0, buyback_available_usdg = 1000,
        buyback_committed_usdg = 0, buyback_spent_usdg = 0, operations_retained_usdg = 0
    WHERE singleton = true`);

  const trader = await pool.query<{ id: string }>(
    "INSERT INTO abc_private.traders(wallet_address) VALUES ($1) RETURNING id",
    [wallet],
  );
  const traderId = trader.rows[0]!.id;
  const queueOne = await pool.query<{ id: string }>(
    `INSERT INTO abc_private.queue_entries(trader_id, status, waiting_period_ms, waiting_started_at, idempotency_key)
     VALUES ($1, 'ANALYSIS', 3600000, clock_timestamp() - interval '2 hours', 'runtime-quote-one') RETURNING id`,
    [traderId],
  );

  const first = await issuePersistentQuote(pool, {
    id: "00000000-0000-4000-8000-000000000001",
    wallet, queueEntryId: queueOne.rows[0]!.id,
    purchaseCostUsdG: 60n, buybackAmountUsdG: 63n,
    abcQuantityAtomic: 100n, executionCostsUsdG: 0n,
    ttlMs: 300_000, analysisEvidence: { source: "isolated-ci-fixture", treasuryBalanceUsdGAtomic: "1000" },
  }, policy);
  assert.equal(first.netReturnBps, 500n);

  const retry = await issuePersistentQuote(pool, {
    id: "00000000-0000-4000-8000-000000000001",
    wallet, queueEntryId: queueOne.rows[0]!.id,
    purchaseCostUsdG: 60n, buybackAmountUsdG: 63n,
    abcQuantityAtomic: 100n, executionCostsUsdG: 0n,
    ttlMs: 300_000, analysisEvidence: { source: "isolated-ci-fixture", treasuryBalanceUsdGAtomic: "1000" },
  }, policy);
  assert.equal(retry.id, first.id);
  assert.equal(retry.expiresAt.getTime(), first.expiresAt.getTime());

  await assert.rejects(
    issuePersistentQuote(pool, {
      id: first.id, wallet, queueEntryId: queueOne.rows[0]!.id,
      purchaseCostUsdG: 60n, buybackAmountUsdG: 63n,
      abcQuantityAtomic: 100n, executionCostsUsdG: 1n,
      ttlMs: 300_000, analysisEvidence: { source: "isolated-ci-fixture", treasuryBalanceUsdGAtomic: "1000" },
    }, policy),
    /different immutable terms/,
  );
  await assert.rejects(
    issuePersistentQuote(pool, {
      id: first.id, wallet, queueEntryId: queueOne.rows[0]!.id,
      purchaseCostUsdG: 60n, buybackAmountUsdG: 63n,
      abcQuantityAtomic: 100n, executionCostsUsdG: 0n,
      ttlMs: 300_000, analysisEvidence: { source: "tampered-evidence", treasuryBalanceUsdGAtomic: "1000" },
    }, policy),
    /different immutable terms/,
  );

  const queueStatus = await pool.query<{ status: string }>(
    "SELECT status FROM abc_private.queue_entries WHERE id = $1",
    [queueOne.rows[0]!.id],
  );
  assert.equal(queueStatus.rows[0]?.status, "QUOTED");

  await pool.query("UPDATE abc_private.queue_entries SET status = 'COMPLETED' WHERE id = $1", [queueOne.rows[0]!.id]);
  const queueTwo = await pool.query<{ id: string }>(
    `INSERT INTO abc_private.queue_entries(trader_id, status, waiting_period_ms, waiting_started_at, idempotency_key)
     VALUES ($1, 'ANALYSIS', 3600000, clock_timestamp() - interval '2 hours', 'runtime-quote-two') RETURNING id`,
    [traderId],
  );

  await assert.rejects(
    issuePersistentQuote(pool, {
      id: "00000000-0000-4000-8000-000000000002",
      wallet, queueEntryId: queueTwo.rows[0]!.id,
      purchaseCostUsdG: 50n, buybackAmountUsdG: 52n,
      abcQuantityAtomic: 80n, executionCostsUsdG: 0n,
      ttlMs: 300_000, analysisEvidence: { source: "isolated-ci-fixture", treasuryBalanceUsdGAtomic: "1000" },
    }, policy),
    /Rolling 24-hour USDG wallet limit exceeded/,
  );

  await pool.query(
    "UPDATE abc_private.quotes SET issued_at = issued_at - interval '16 minutes', expires_at = expires_at - interval '16 minutes' WHERE id = $1",
    [first.id],
  );
  const expiryProbe = await pool.query<{ stale: boolean }>(
    `SELECT expires_at <= clock_timestamp() - interval '10 minutes' AS stale
       FROM abc_private.quotes WHERE id = $1`,
    [first.id],
  );
  assert.equal(expiryProbe.rows[0]?.stale, true, "test quote must be beyond the ten-minute finality grace");
  await assert.rejects(
    issuePersistentQuote(pool, {
      id: first.id, wallet, queueEntryId: queueOne.rows[0]!.id,
      purchaseCostUsdG: 60n, buybackAmountUsdG: 63n,
      abcQuantityAtomic: 100n, executionCostsUsdG: 0n,
      ttlMs: 300_000, analysisEvidence: { source: "isolated-ci-fixture", treasuryBalanceUsdGAtomic: "1000" },
    }, policy),
    /non-retryable state/,
  );
  await assert.rejects(
    issuePersistentQuote(pool, {
      id: first.id, wallet, queueEntryId: queueOne.rows[0]!.id,
      purchaseCostUsdG: 60n, buybackAmountUsdG: 63n,
      abcQuantityAtomic: 100n, executionCostsUsdG: 0n,
      ttlMs: 300_000, analysisEvidence: { source: "isolated-ci-fixture", treasuryBalanceUsdGAtomic: "1000" },
    }, policy),
    /non-retryable state/,
  );

  const result = await pool.query<{
    quote_count: string; reservation_count: string; reservation_status: string;
    quote_status: string; release_ledger_count: string; available: string;
    committed: string; queue_status: string;
  }>(`SELECT
      (SELECT count(*) FROM abc_private.quotes)::text AS quote_count,
      (SELECT count(*) FROM abc_private.quote_reservations)::text AS reservation_count,
      (SELECT status FROM abc_private.quote_reservations WHERE quote_id = $2) AS reservation_status,
      (SELECT status FROM abc_private.quotes WHERE id = $2) AS quote_status,
      (SELECT count(*) FROM abc_private.treasury_ledger WHERE event_type = 'RESERVATION_RELEASE')::text AS release_ledger_count,
      buyback_available_usdg::text AS available,
      buyback_committed_usdg::text AS committed,
      (SELECT status FROM abc_private.queue_entries WHERE id = $1) AS queue_status
    FROM abc_private.treasury_state WHERE singleton = true`, [queueTwo.rows[0]!.id, first.id]);

  assert.deepEqual(result.rows[0], {
    quote_count: "1", reservation_count: "1", reservation_status: "RELEASED",
    quote_status: "EXPIRED", release_ledger_count: "2",
    available: "1000", committed: "0", queue_status: "ANALYSIS",
  });
});

test("concurrent TypeScript quote issuer calls serialize treasury reservations in PostgreSQL", async () => {
  await pool.query(`TRUNCATE abc_private.settlements, abc_private.treasury_ledger,
    abc_private.quote_reservations, abc_private.quotes,
    abc_private.creator_fee_receipts, abc_private.queue_entries,
    abc_private.traders RESTART IDENTITY CASCADE`);
  await pool.query(`UPDATE abc_private.treasury_state
    SET creator_fees_received_usdg = 0, buyback_available_usdg = 1000,
        buyback_committed_usdg = 0, buyback_spent_usdg = 0, operations_retained_usdg = 0
    WHERE singleton = true`);

  const wallets = [
    "0x00000000000000000000000000000000000000ab",
    "0x00000000000000000000000000000000000000ac",
  ];
  const traders = await Promise.all(wallets.map((address) =>
    pool.query<{ id: string }>(
      "INSERT INTO abc_private.traders(wallet_address) VALUES ($1) RETURNING id",
      [address],
    ),
  ));
  const traderIds = traders.map((result) => result.rows[0]!.id);
  const queues = await Promise.all(traderIds.map((traderId, index) =>
    pool.query<{ id: string }>(
      `INSERT INTO abc_private.queue_entries
         (trader_id, status, waiting_period_ms, waiting_started_at, idempotency_key)
       VALUES ($1, 'ANALYSIS', 3600000, clock_timestamp() - interval '2 hours', $2)
       RETURNING id`,
      [traderId, `concurrent-issuer-${index}`],
    ),
  ));
  const queueIds = queues.map((result) => result.rows[0]!.id);

  const requests = queueIds.map((queueEntryId, index) => ({
    id: index === 0
      ? "00000000-0000-4000-8000-000000000011"
      : "00000000-0000-4000-8000-000000000012",
    wallet: wallets[index]!,
    queueEntryId,
    purchaseCostUsdG: 60n,
    buybackAmountUsdG: 63n,
    abcQuantityAtomic: 100n,
    executionCostsUsdG: 0n,
    ttlMs: 300_000,
    analysisEvidence: { source: "concurrent-issuer-ci-fixture", request: index, treasuryBalanceUsdGAtomic: "1000" },
  }));

  // Both service calls begin together for distinct wallets and use independent PostgreSQL clients.
  // The singleton treasury FOR UPDATE lock must serialize the shared reserve checks and updates.
  const outcomes = await Promise.allSettled(
    requests.map((request) => issuePersistentQuote(pool, request, policy)),
  );
  const fulfilled = outcomes.filter((outcome) => outcome.status === "fulfilled");
  const rejected = outcomes.filter((outcome) => outcome.status === "rejected");
  assert.equal(fulfilled.length, 2, "both independently eligible requests should issue quotes");
  assert.equal(rejected.length, 0, "neither request should be rejected while treasury funds both");

  const state = await pool.query<{
    quote_count: string;
    reservation_count: string;
    reservation_ledger_count: string;
    available: string;
    committed: string;
    quoted_queues: string;
    analysis_queues: string;
  }>(`SELECT
      (SELECT count(*) FROM abc_private.quotes)::text AS quote_count,
      (SELECT count(*) FROM abc_private.quote_reservations)::text AS reservation_count,
      (SELECT count(*) FROM abc_private.treasury_ledger WHERE event_type = 'QUOTE_RESERVATION')::text AS reservation_ledger_count,
      buyback_available_usdg::text AS available,
      buyback_committed_usdg::text AS committed,
      (SELECT count(*) FROM abc_private.queue_entries WHERE trader_id = ANY($1::uuid[]) AND status = 'QUOTED')::text AS quoted_queues,
      (SELECT count(*) FROM abc_private.queue_entries WHERE trader_id = ANY($1::uuid[]) AND status = 'ANALYSIS')::text AS analysis_queues
    FROM abc_private.treasury_state WHERE singleton = true`, [traderIds]);

  assert.deepEqual(state.rows[0], {
    quote_count: "2",
    reservation_count: "2",
    reservation_ledger_count: "4",
    available: "874",
    committed: "126",
    quoted_queues: "2",
    analysis_queues: "0",
  });
});

test("persistent queue lifecycle enforces idempotency, single-active-entry and the full waiting period", async () => {
  const walletAddress = "0x00000000000000000000000000000000000000dd";
  const trader = await pool.query<{ id: string }>(
    "INSERT INTO abc_private.traders(wallet_address) VALUES ($1) RETURNING id",
    [walletAddress],
  );
  const traderId = trader.rows[0]!.id;

  const request = { traderId, waitingPeriodMs: 3_600_000, idempotencyKey: "queue-service-ci-entry-one" };
  const first = await enqueueQueueEntry(pool, request);
  assert.equal(first.status, "QUEUED");
  assert.equal(first.waitingPeriodMs, 3_600_000);

  const retry = await enqueueQueueEntry(pool, request);
  assert.equal(retry.id, first.id, "idempotent retry returns the original queue entry");

  await assert.rejects(
    enqueueQueueEntry(pool, { ...request, waitingPeriodMs: 7_200_000 }),
    /different immutable terms/,
  );
  await assert.rejects(
    enqueueQueueEntry(pool, { ...request, idempotencyKey: "queue-service-ci-entry-duplicate" }),
    /already has an active queue entry/,
  );

  const waiting = await startNextQueueEntry(pool);
  assert.equal(waiting?.id, first.id);
  assert.equal(waiting?.status, "WAITING");
  assert.ok(waiting?.waitingStartedAt instanceof Date);

  assert.equal(await advanceQueueEntryToAnalysis(pool, first.id), null,
    "analysis must not begin before the full waiting period");
  await pool.query(
    "UPDATE abc_private.queue_entries SET waiting_started_at = clock_timestamp() - interval '2 hours' WHERE id = $1",
    [first.id],
  );
  const analysis = await advanceQueueEntryToAnalysis(pool, first.id);
  assert.equal(analysis?.status, "ANALYSIS");

  assert.equal(await cancelQueueEntry(pool, first.id), true);
  assert.equal(await cancelQueueEntry(pool, first.id), false,
    "cancellation is a one-way transition");

  const second = await enqueueQueueEntry(pool, {
    traderId, waitingPeriodMs: 86_400_000, idempotencyKey: "queue-service-ci-entry-two",
  });
  assert.equal(second.status, "QUEUED");
  assert.equal(await cancelQueueEntry(pool, second.id), true);

  await assert.rejects(
    enqueueQueueEntry(pool, { ...request, waitingPeriodMs: 59 * 60 * 1000, idempotencyKey: "queue-service-invalid-wait" }),
    /between 1 and 24 hours/,
  );
});

test("expiry worker releases expired USDG reservations once and reopens the queue entry", async () => {
  await pool.query(`TRUNCATE abc_private.settlements, abc_private.treasury_ledger,
    abc_private.quote_reservations, abc_private.quotes,
    abc_private.creator_fee_receipts, abc_private.queue_entries,
    abc_private.traders RESTART IDENTITY CASCADE`);
  await pool.query(`UPDATE abc_private.treasury_state
    SET creator_fees_received_usdg = 0, buyback_available_usdg = 100,
        buyback_committed_usdg = 50, buyback_spent_usdg = 0
    WHERE singleton = true`);
  const trader = await pool.query<{ id: string }>(
    "INSERT INTO abc_private.traders(wallet_address) VALUES ($1) RETURNING id",
    ["0x00000000000000000000000000000000000000ee"],
  );
  const traderId = trader.rows[0]!.id;
  const queue = await pool.query<{ id: string }>(
    `INSERT INTO abc_private.queue_entries
       (trader_id, status, waiting_period_ms, waiting_started_at, idempotency_key)
     VALUES ($1, 'QUOTED', 3600000, clock_timestamp() - interval '2 hours', 'expiry-worker-queue')
     RETURNING id`,
    [traderId],
  );
  const quoteId = "00000000-0000-4000-8000-000000000021";
  await pool.query(
    `INSERT INTO abc_private.quotes
       (id, queue_entry_id, trader_id, status, purchase_cost_usdg_atomic,
        buyback_amount_usdg_atomic, abc_quantity_atomic, execution_costs_usdg_atomic,
        net_return_usdg_atomic, net_return_bps, issued_at, expires_at, analysis_evidence)
     VALUES ($1, $2, $3, 'ISSUED', 40, 50, 100, 0, 10, 2500,
             clock_timestamp() - interval '20 minutes',
             clock_timestamp() - interval '5 minutes', '{"source":"expiry-worker-ci"}'::jsonb)`,
    [quoteId, queue.rows[0]!.id, traderId],
  );
  await pool.query(
    "INSERT INTO abc_private.quote_reservations(quote_id, amount_usdg_atomic) VALUES ($1, 50)",
    [quoteId],
  );
  const withinFinalityGrace = await releaseExpiredQuoteReservations(pool, 10);
  assert.deepEqual(withinFinalityGrace, { scanned: 0, released: [] },
    "an expired quote remains reserved during the ten-minute finality grace");
  await pool.query(
    "UPDATE abc_private.quotes SET expires_at = clock_timestamp() - interval '15 minutes' WHERE id = $1",
    [quoteId],
  );
  const batch = await releaseExpiredQuoteReservations(pool, 10);
  assert.deepEqual(batch, { scanned: 1, released: [quoteId] });
  assert.equal(await releaseExpiredQuoteReservation(pool, quoteId), false);
  assert.deepEqual(await releaseExpiredQuoteReservations(pool, 10), { scanned: 0, released: [] });
  const state = await pool.query<{
    quote_status: string; reservation_status: string; available: string;
    committed: string; release_ledger_count: string; queue_status: string;
  }>(`SELECT
      (SELECT status FROM abc_private.quotes WHERE id = $1) AS quote_status,
      (SELECT status FROM abc_private.quote_reservations WHERE quote_id = $1) AS reservation_status,
      buyback_available_usdg::text AS available,
      buyback_committed_usdg::text AS committed,
      (SELECT count(*) FROM abc_private.treasury_ledger WHERE event_type = 'RESERVATION_RELEASE')::text AS release_ledger_count,
      (SELECT status FROM abc_private.queue_entries WHERE id = $2) AS queue_status
    FROM abc_private.treasury_state WHERE singleton = true`,
    [quoteId, queue.rows[0]!.id],
  );
  assert.deepEqual(state.rows[0], {
    quote_status: "EXPIRED", reservation_status: "RELEASED", available: "150",
    committed: "0", release_ledger_count: "2", queue_status: "ANALYSIS",
  });
});

test("read-only treasury audit reconciles verified fee receipts and accounting ledger without wallet-balance checks", async () => {
  await pool.query(`TRUNCATE abc_private.settlements, abc_private.settlement_intents,
    abc_private.referral_withdrawals, abc_private.referral_ledger, abc_private.referral_rewards,
    abc_private.treasury_ledger, abc_private.creator_fee_claim_receipts,
    abc_private.quote_reservations, abc_private.quotes,
    abc_private.creator_fee_receipts, abc_private.queue_entries,
    abc_private.traders RESTART IDENTITY CASCADE`);
  await pool.query(`UPDATE abc_private.treasury_state
    SET creator_fees_received_usdg = 270000000, buyback_available_usdg = 216000000,
        buyback_committed_usdg = 0, buyback_spent_usdg = 0, operations_retained_usdg = 44000000
    WHERE singleton = true`);

  const receipt = await pool.query<{ id: string }>(
    `INSERT INTO abc_private.creator_fee_receipts
       (chain_id, transaction_hash, log_index, recipient_wallet, fee_bps,
        total_fee_bps, pons_protocol_fee_bps, gross_trade_usdg_atomic, amount_usdg_atomic, eligible_abc_trade,
        finalized, block_number)
     VALUES ('4663', '0xabc-treasury-audit-fixture', 0, '0x7d2fdbd9d99287c866f97fa161469ce828f52dfa',
             270, 300, 30, 10000000000, 270000000, true, true, 12345)
     RETURNING id`,
  );
  await pool.query(
    `INSERT INTO abc_private.creator_fee_receipts
       (chain_id, transaction_hash, log_index, recipient_wallet, fee_bps,
        total_fee_bps, pons_protocol_fee_bps, gross_trade_usdg_atomic, amount_usdg_atomic, eligible_abc_trade,
        finalized, block_number)
     VALUES ('4663', '0xabc-treasury-audit-fixture-2', 1, '0x7d2fdbd9d99287c866f97fa161469ce828f52dfa',
             270, 300, 30, 1111111111, 30000000, true, true, 12346)`,
  );
  await pool.query(
    `INSERT INTO abc_private.creator_fee_claim_receipts
       (chain_id, transaction_hash, log_index, recipient_wallet, amount_usdg_atomic, block_number, finalized)
     VALUES ('4663', '0x${"a".repeat(64)}', 2, '0x7d2fdbd9d99287c866f97fa161469ce828f52dfa', 270000000, 12347, true)`,
  );
  await pool.query(
    `WITH journal AS (SELECT gen_random_uuid() AS id)
     INSERT INTO abc_private.treasury_ledger
       (journal_id, account, delta_usdg_atomic, event_type, reference_id, idempotency_key)
     SELECT journal.id, entry.account, entry.delta, 'CREATOR_FEE_RECEIPT', $1, entry.key
       FROM journal
       CROSS JOIN (VALUES
         ('CREATOR_FEES_RECEIVED'::text, 270000000::numeric, 'audit-receipt:creator-fees'),
         ('BUYBACK_AVAILABLE'::text, 216000000::numeric, 'audit-receipt:buyback-available'),
         ('OPERATIONS_RETAINED'::text, 54000000::numeric, 'audit-receipt:operations-retained')
       ) AS entry(account, delta, key)`,
    [receipt.rows[0]!.id],
  );

  const referrer = await pool.query<{ id: string }>(
    "INSERT INTO abc_private.traders(wallet_address) VALUES ($1) RETURNING id",
    ["0x00000000000000000000000000000000000000ad"],
  );
  const withdrawal = await pool.query<{ id: string }>(
    `INSERT INTO abc_private.referral_withdrawals
       (referrer_trader_id,amount_usdg_atomic,status,idempotency_key,reserved_at)
     VALUES ($1,10000000,'RESERVED_FOR_MANUAL_PAYOUT','audit-withdrawal',clock_timestamp())
     RETURNING id`,
    [referrer.rows[0]!.id],
  );
  const withdrawalId = withdrawal.rows[0]!.id;
  await pool.query(
    `INSERT INTO abc_private.referral_ledger
       (referrer_trader_id,event_type,delta_usdg_atomic,withdrawal_id,idempotency_key)
     VALUES ($1,'WITHDRAWAL_RESERVATION',-10000000,$2,$3)`,
    [referrer.rows[0]!.id, withdrawalId, "referral-withdrawal-reserve:" + withdrawalId],
  );
  await pool.query(
    `INSERT INTO abc_private.treasury_ledger
       (journal_id,account,delta_usdg_atomic,event_type,reference_id,idempotency_key)
     VALUES ($1,'OPERATIONS_RETAINED',-10000000,'RESERVE_ALLOCATION',$1,$2)`,
    [withdrawalId, "referral-operations-reserve:" + withdrawalId],
  );

  const valid = await readTreasuryReconciliation(pool);
  assert.equal(valid.reconciled, true);
  assert.equal(valid.creatorFeesReceivedUsdG, 270000000n);
  assert.equal(valid.creatorFeeAccruedUsdG, 300000000n);
  assert.equal(valid.creatorFeeClaimedUsdG, 270000000n);
  assert.equal(valid.unclaimedCreatorFeesUsdG, 30000000n,
    "accrued but unclaimed fees are not treated as cash received");
  assert.equal(valid.buybackAvailableUsdG, 216000000n);
  assert.equal(valid.operationsRetainedUsdG, 44000000n);
  assert.equal(valid.operationsPayoutsReservedUsdG, 10000000n);
  assert.equal(valid.operationsPayoutsPaidUsdG, 0n);
  assert.equal(valid.checks.operationsRetainedMatchesLedger, true);
  assert.equal(valid.checks.creatorFeesMatchClaimReceipts, true);
  assert.equal(valid.checks.accruedFeesCoverClaims, true);
  assert.equal(valid.checks.inflowsMatchTreasuryBuckets, true);
  assert.equal(valid.checks.availableMatchesLedger, true);
  assert.equal(valid.referralWithdrawalLedgerMismatches, 0);

  const maintenanceRpc = async (method: string) => {
    if (method === "eth_chainId") return "0x1237";
    if (method === "eth_call") return "0x" + (270000000n).toString(16).padStart(64, "0");
    return null;
  };
  const maintenance = createTreasuryMaintenanceHandler(
    pool, "audit-cron-secret", maintenanceRpc,
    async () => ({ status: "DISABLED" }),
  );
  const unauthorized = await maintenance(new Request("https://abc.test/api/cron/treasury-maintenance"));
  assert.equal(unauthorized.status, 401);
  const authorized = await maintenance(new Request("https://abc.test/api/cron/treasury-maintenance", {
    headers: { authorization: "Bearer audit-cron-secret" },
  }));
  assert.equal(authorized.status, 200);
  const maintenanceBody = await authorized.json() as {
    status: string;
    reconciliation: { checks: { availableMatchesLedger: boolean; onchainBalanceCoversAccountedTreasury?: boolean } };
  };
  assert.equal(maintenanceBody.status, "RECONCILED");
  assert.equal(maintenanceBody.reconciliation.checks.availableMatchesLedger, true);
  assert.equal("onchainBalanceCoversAccountedTreasury" in maintenanceBody.reconciliation.checks, false,
    "maintenance does not read or gate on the execution Treasury wallet balance");

  await pool.query(
    "UPDATE abc_private.treasury_state SET buyback_available_usdg = buyback_available_usdg + 1 WHERE singleton = true",
  );
  const mismatch = await readTreasuryReconciliation(pool);
  assert.equal(mismatch.reconciled, false);
  assert.equal(mismatch.checks.availableMatchesLedger, false,
    "audit reports a balance discrepancy and never repairs it");
});

test.after(async () => {
  await pool.end();
});
