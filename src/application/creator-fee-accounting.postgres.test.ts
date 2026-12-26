import test from "node:test";
import assert from "node:assert/strict";
import { Pool } from "pg";
import { recordVerifiedCreatorFeeReceipt } from "./creator-fee-accounting.js";

const pool = new Pool({
  host: process.env.PGHOST ?? "localhost",
  port: Number(process.env.PGPORT ?? 5432),
  user: process.env.PGUSER ?? "abc_test",
  password: process.env.PGPASSWORD ?? "abc_test",
  database: process.env.PGDATABASE ?? "abc_test",
  max: 2,
});

const txHash = "0x" + "b".repeat(64);
const wallet = "0x7d2fdbd9d99287c866f97fa161469ce828f52dfa";
let baseline: { creator: string; buyback: string; committed: string; spent: string; operations: string } | undefined;
let receiptId: string | undefined;

test("verified fee receipt credits 270 bps once and allocates 80/20 atomically", async () => {
  const before = await pool.query<{
    creator: string; buyback: string; committed: string; spent: string; operations: string;
  }>(`SELECT creator_fees_received_usdg::text AS creator,
      buyback_available_usdg::text AS buyback,
      buyback_committed_usdg::text AS committed,
      buyback_spent_usdg::text AS spent,
      operations_retained_usdg::text AS operations
    FROM abc_private.treasury_state WHERE singleton=true`);
  baseline = before.rows[0];
  assert.ok(baseline);

  const evidence = {
    chainId: 4663,
    transactionHash: txHash,
    logIndex: 3,
    recipientWallet: wallet,
    blockNumber: 12_345n,
    grossTradeUsdGAtomic: 100_000_000n,
    totalFeeUsdGAtomic: 3_000_000n,
    projectFeeUsdGAtomic: 2_700_000n,
    ponsProtocolFeeUsdGAtomic: 300_000n,
    eligibleAbcTrade: true,
    finalized: true,
  };

  const first = await recordVerifiedCreatorFeeReceipt(pool, evidence, wallet);
  assert.equal(first.recorded, true);
  assert.ok(first.receiptId);
  receiptId = first.receiptId;
  assert.equal(first.projectFeeUsdGAtomic, 2_700_000n);
  assert.equal(first.buybackAllocatedUsdGAtomic, 2_160_000n);
  assert.equal(first.operationsAllocatedUsdGAtomic, 540_000n);

  const duplicate = await recordVerifiedCreatorFeeReceipt(pool, evidence, wallet);
  assert.equal(duplicate.recorded, false);

  const after = await pool.query<{
    creator: string; buyback: string; committed: string; spent: string; operations: string;
  }>(`SELECT creator_fees_received_usdg::text AS creator,
      buyback_available_usdg::text AS buyback,
      buyback_committed_usdg::text AS committed,
      buyback_spent_usdg::text AS spent,
      operations_retained_usdg::text AS operations
    FROM abc_private.treasury_state WHERE singleton=true`);
  assert.equal(BigInt(after.rows[0]!.creator) - BigInt(baseline.creator), 2_700_000n);
  assert.equal(BigInt(after.rows[0]!.buyback) - BigInt(baseline.buyback), 2_160_000n);
  assert.equal(BigInt(after.rows[0]!.operations) - BigInt(baseline.operations), 540_000n);
  assert.equal(after.rows[0]!.committed, baseline.committed);
  assert.equal(after.rows[0]!.spent, baseline.spent);

  const ledger = await pool.query<{ count: string }>(
    "SELECT count(*)::text AS count FROM abc_private.treasury_ledger WHERE reference_id=$1",
    [receiptId],
  );
  assert.equal(Number(ledger.rows[0]!.count), 3);

  await assert.rejects(
    recordVerifiedCreatorFeeReceipt(pool, {
      ...evidence, projectFeeUsdGAtomic: 2_699_999n,
    }, wallet),
    /approved 300\/270\/30-bps fee model/,
  );
  await assert.rejects(
    recordVerifiedCreatorFeeReceipt(pool, evidence, "0x0000000000000000000000000000000000000001"),
    /recipient does not match/,
  );
});

test.after(async () => {
  if (receiptId && baseline) {
    await pool.query("DELETE FROM abc_private.treasury_ledger WHERE reference_id=$1", [receiptId]);
    await pool.query("DELETE FROM abc_private.creator_fee_receipts WHERE id=$1", [receiptId]);
    await pool.query(`UPDATE abc_private.treasury_state
      SET creator_fees_received_usdg=$1,
          buyback_available_usdg=$2,
          buyback_committed_usdg=$3,
          buyback_spent_usdg=$4,
          operations_retained_usdg=$5,
          updated_at=clock_timestamp()
      WHERE singleton=true`, [
        baseline.creator, baseline.buyback, baseline.committed, baseline.spent, baseline.operations,
      ]);
  }
  await pool.end();
});
