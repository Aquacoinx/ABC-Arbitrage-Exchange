import test from "node:test";
import assert from "node:assert/strict";
import { Pool } from "pg";
import { createParticipantRegistrationHandler } from "./participant-registration-api.js";
import { startNextQueueEntry, advanceQueueEntryToAnalysis } from "./queue-service.js";
import { issuePersistentQuote } from "./quote-issuer.js";
import { finalizeVerifiedSettlement } from "./verified-settlement.js";

const pool = new Pool({
  host: process.env.PGHOST ?? "localhost",
  port: Number(process.env.PGPORT ?? 5432),
  user: process.env.PGUSER ?? "abc_test",
  password: process.env.PGPASSWORD ?? "abc_test",
  database: process.env.PGDATABASE ?? "abc_test",
  max: 3,
});

test("simulates registration through queue, treasury-backed quote, finalized settlement and referral accrual without sending a transaction", async () => {
  const userId = "00000000-0000-4000-8000-0000000000f9";
  const referrerWallet = "0x00000000000000000000000000000000000000f6";
  const participantWallet = "0x00000000000000000000000000000000000000f7";
  const projectWallet = "0x0000000000000000000000000000000000000abc";
  const referralCode = "A1B2C3D4E5F60718";
  const quoteId = "00000000-0000-4000-8000-0000000000f8";
  const transactionHash = "0x" + "a".repeat(64);
  let referrerId = "";
  let participantId = "";
  const previousTreasury = await pool.query<{
    available: string; committed: string; spent: string; operations: string;
  }>(
    `SELECT buyback_available_usdg::text AS available,
            buyback_committed_usdg::text AS committed,
            buyback_spent_usdg::text AS spent,
            operations_retained_usdg::text AS operations
       FROM abc_private.treasury_state WHERE singleton=true`,
  );
  const previous = previousTreasury.rows[0]!;
  const cleanup = async () => {
    if (referrerId) {
      await pool.query("DELETE FROM abc_private.referral_ledger WHERE referrer_trader_id=$1", [referrerId]);
      await pool.query("DELETE FROM abc_private.referral_rewards WHERE referrer_trader_id=$1 OR referred_trader_id=$2", [referrerId, participantId || null]);
    }
    if (participantId) {
      await pool.query("DELETE FROM abc_private.settlements WHERE trader_id=$1", [participantId]);
      await pool.query("DELETE FROM abc_private.quote_reservations WHERE quote_id=$1", [quoteId]);
      await pool.query("DELETE FROM abc_private.quotes WHERE id=$1", [quoteId]);
      await pool.query("DELETE FROM abc_private.queue_entries WHERE trader_id=$1", [participantId]);
    }
    await pool.query("DELETE FROM abc_private.treasury_ledger WHERE reference_id=$1", [quoteId]);
    if (participantId) await pool.query("DELETE FROM abc_private.traders WHERE id=$1", [participantId]);
    if (referrerId) await pool.query("DELETE FROM abc_private.traders WHERE id=$1", [referrerId]);
    await pool.query(
      `UPDATE abc_private.treasury_state
          SET buyback_available_usdg=$1, buyback_committed_usdg=$2,
              buyback_spent_usdg=$3, operations_retained_usdg=$4
        WHERE singleton=true`,
      [previous.available, previous.committed, previous.spent, previous.operations],
    );
  };
  try {
    await cleanup();
    const referrer = await pool.query<{ id: string }>(
      "INSERT INTO abc_private.traders(wallet_address,referral_code) VALUES($1,$2) RETURNING id",
      [referrerWallet, referralCode],
    );
    referrerId = referrer.rows[0]!.id;
    await pool.query(
      `UPDATE abc_private.treasury_state
          SET buyback_available_usdg=200000000, buyback_committed_usdg=0,
              buyback_spent_usdg=0, operations_retained_usdg=0
        WHERE singleton=true`,
    );

    const register = createParticipantRegistrationHandler(
      pool,
      async (token) => token === "simulated-session"
        ? { id: userId, walletAddress: participantWallet }
        : null,
      true,
    );
    const registration = await register(new Request("https://local.test/api/participant/register", {
      method: "POST",
      headers: {
        authorization: "Bearer simulated-session",
        "content-type": "application/json",
        "idempotency-key": "participant-journey-simulation",
      },
      body: JSON.stringify({ waitingPeriodMs: 3_600_000, referralCode }),
    }));
    const registered = await registration.json() as { registered: boolean; queue: { id: string; status: string } };
    assert.equal(registration.status, 200);
    assert.equal(registered.registered, true);
    assert.equal(registered.queue.status, "QUEUED");

    const participant = await pool.query<{ id: string; referred_by_trader_id: string | null }>(
      "SELECT id,referred_by_trader_id FROM abc_private.traders WHERE auth_user_id=$1",
      [userId],
    );
    participantId = participant.rows[0]!.id;
    assert.equal(participant.rows[0]!.referred_by_trader_id, referrerId);

    const waiting = await startNextQueueEntry(pool);
    assert.equal(waiting?.id, registered.queue.id);
    await pool.query(
      "UPDATE abc_private.queue_entries SET waiting_started_at=clock_timestamp()-interval '2 hours' WHERE id=$1",
      [registered.queue.id],
    );
    const analysis = await advanceQueueEntryToAnalysis(pool, registered.queue.id);
    assert.equal(analysis?.status, "ANALYSIS");

    const quote = await issuePersistentQuote(pool, {
      id: quoteId,
      wallet: participantWallet,
      queueEntryId: registered.queue.id,
      purchaseCostUsdG: 100_000_000n,
      buybackAmountUsdG: 105_000_000n,
      abcQuantityAtomic: 1_000_000n,
      executionCostsUsdG: 1_000_000n,
      ttlMs: 300_000,
      analysisEvidence: { source: "TEST_ONLY_SIMULATION", executionEnabled: false },
    }, {
      maxRolling24hUsdGAtomic: 200_000_000n,
      minimumNetReturnBps: 200n,
      maximumNetReturnBps: 500n,
      maximumQuoteTtlMs: 600_000,
    });
    assert.equal(quote.netReturnBps, 400n);

    const settled = await finalizeVerifiedSettlement(
      pool,
      quote.id,
      projectWallet,
      async (expected) => ({
        tradeId: expected.quoteId,
        wallet: expected.projectWallet,
        abcReceivedAtomic: expected.expectedAbcAtomic,
        usdgPaidAtomic: expected.expectedUsdGAtomic,
        transactionHash,
        confirmed: true,
        finalized: true,
        logIndex: 7,
      }),
    );
    assert.equal(settled.transactionHash, transactionHash);
    assert.equal(settled.referralAccrual.accrued, true);
    assert.equal(settled.referralAccrual.rewardUsdGAtomic, 400_000n);

    const result = await pool.query<{
      quote_status: string; queue_status: string; finalized: boolean;
      buyback_spent: string; buyback_committed: string; reward: string;
      referral_balance: string;
    }>(
      `SELECT
        (SELECT status FROM abc_private.quotes WHERE id=$1) AS quote_status,
        (SELECT status FROM abc_private.queue_entries WHERE id=$2) AS queue_status,
        (SELECT finalized FROM abc_private.settlements WHERE id=$3) AS finalized,
        (SELECT buyback_spent_usdg::text FROM abc_private.treasury_state WHERE singleton=true) AS buyback_spent,
        (SELECT buyback_committed_usdg::text FROM abc_private.treasury_state WHERE singleton=true) AS buyback_committed,
        (SELECT reward_usdg_atomic::text FROM abc_private.referral_rewards WHERE settlement_id=$3) AS reward,
        (SELECT sum(delta_usdg_atomic)::text FROM abc_private.referral_ledger WHERE referrer_trader_id=$4) AS referral_balance`,
      [quoteId, registered.queue.id, settled.settlementId, referrerId],
    );
    assert.deepEqual(result.rows[0], {
      quote_status: "SETTLED",
      queue_status: "COMPLETED",
      finalized: true,
      buyback_spent: "105000000",
      buyback_committed: "0",
      reward: "400000",
      referral_balance: "400000",
    });
  } finally {
    await cleanup();
  }
});

test.after(async () => { await pool.end(); });
