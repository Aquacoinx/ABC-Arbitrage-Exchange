import test from "node:test";
import assert from "node:assert/strict";
import { Pool } from "pg";
import { issuePersistentQuote } from "./quote-issuer.js";

const pool = new Pool({
  host: process.env.PGHOST ?? "localhost",
  port: Number(process.env.PGPORT ?? 5432),
  user: process.env.PGUSER ?? "abc_test",
  password: process.env.PGPASSWORD ?? "abc_test",
  database: process.env.PGDATABASE ?? "abc_test",
  max: 2,
});

test("settlement persistence accepts finalized quote-linked fixture and rejects duplicate or unfinalized rows", async () => {
  await pool.query(`TRUNCATE abc_private.settlements, abc_private.treasury_ledger,
    abc_private.quote_reservations, abc_private.quotes,
    abc_private.creator_fee_receipts, abc_private.queue_entries,
    abc_private.traders RESTART IDENTITY CASCADE`);
  await pool.query(`UPDATE abc_private.treasury_state
    SET creator_fees_received_usdg=0, buyback_available_usdg=1000,
        buyback_committed_usdg=0, buyback_spent_usdg=0, operations_retained_usdg=0
    WHERE singleton=true`);

  const wallet = "0x00000000000000000000000000000000000000e1";
  const trader = await pool.query<{ id: string }>(
    "INSERT INTO abc_private.traders(wallet_address) VALUES($1) RETURNING id", [wallet],
  );
  const traderId = trader.rows[0]!.id;
  const queue = await pool.query<{ id: string }>(
    `INSERT INTO abc_private.queue_entries
       (trader_id,status,waiting_period_ms,waiting_started_at,idempotency_key)
     VALUES($1,'ANALYSIS',3600000,clock_timestamp()-interval '2 hours','settlement-fixture-queue')
     RETURNING id`, [traderId],
  );
  const quote = await issuePersistentQuote(pool, {
    id: "00000000-0000-4000-8000-0000000000e1",
    wallet, queueEntryId: queue.rows[0]!.id,
    purchaseCostUsdG: 100n, buybackAmountUsdG: 103n,
    abcQuantityAtomic: 1_000n, executionCostsUsdG: 0n,
    ttlMs: 300_000, analysisEvidence: { label: "TEST_ONLY_SETTLEMENT_FIXTURE" },
  }, {
    maxRolling24hUsdGAtomic: 500n,
    minimumNetReturnBps: 200n,
    maximumNetReturnBps: 500n,
    maximumQuoteTtlMs: 300_000,
  });

  const transactionHash = "0x" + "e".repeat(64);
  const insert = `INSERT INTO abc_private.settlements
    (quote_id,trader_id,transaction_hash,log_index,project_paid_usdg_atomic,project_received_abc_atomic,finalized)
    VALUES($1,$2,$3,0,103,1000,true) RETURNING id`;
  const saved = await pool.query<{ id: string }>(insert, [quote.id, traderId, transactionHash]);
  assert.equal(saved.rowCount, 1);

  await assert.rejects(
    pool.query(insert, [quote.id, traderId, transactionHash]),
    (error: unknown) => (error as { code?: string }).code === "23505",
  );
  await assert.rejects(
    pool.query(
      `INSERT INTO abc_private.settlements
        (quote_id,trader_id,transaction_hash,log_index,project_paid_usdg_atomic,project_received_abc_atomic,finalized)
       VALUES($1,$2,$3,1,103,1000,false)`,
      [quote.id, traderId, "0x" + "f".repeat(64)],
    ),
    (error: unknown) => (error as { code?: string }).code === "23514",
  );

  const count = await pool.query<{ count: string }>(
    "SELECT count(*)::text AS count FROM abc_private.settlements WHERE quote_id=$1", [quote.id],
  );
  assert.equal(count.rows[0]?.count, "1");
});

test.after(async () => {
  await pool.end();
});
