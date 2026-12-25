#!/usr/bin/env bash
set -euo pipefail

: "${PGHOST:?PGHOST is required}"
: "${PGUSER:?PGUSER is required}"
: "${PGDATABASE:?PGDATABASE is required}"
: "${PGPASSWORD:?PGPASSWORD is required}"

export PGPORT="${PGPORT:-5432}"
PSQL=(psql -X -v ON_ERROR_STOP=1)

"${PSQL[@]}" -f database/abc-foundation.sql

# Start each test from a known isolated state.
"${PSQL[@]}" <<'SQL'
TRUNCATE abc_private.settlements, abc_private.treasury_ledger,
  abc_private.quote_reservations, abc_private.quotes,
  abc_private.creator_fee_receipts, abc_private.queue_entries,
  abc_private.traders RESTART IDENTITY CASCADE;
UPDATE abc_private.treasury_state
SET creator_fees_received_usdg = 0,
    buyback_available_usdg = 1000,
    buyback_committed_usdg = 0,
    buyback_spent_usdg = 0
WHERE singleton = true;
SQL

# Two concurrent 800-unit reservations against 1,000 units:
# exactly one must succeed; the conditional UPDATE serializes on the row lock.
reserve_sql="UPDATE abc_private.treasury_state
SET buyback_available_usdg = buyback_available_usdg - 800,
    buyback_committed_usdg = buyback_committed_usdg + 800,
    updated_at = now()
WHERE singleton = true AND buyback_available_usdg >= 800
RETURNING singleton;"
"${PSQL[@]}" -Atc "$reserve_sql" > /tmp/abc-reserve-a.out &
pid_a=$!
"${PSQL[@]}" -Atc "$reserve_sql" > /tmp/abc-reserve-b.out &
pid_b=$!
wait "$pid_a"
wait "$pid_b"

"${PSQL[@]}" <<'SQL'
DO $$
DECLARE available numeric(78,0); committed numeric(78,0);
BEGIN
  SELECT buyback_available_usdg, buyback_committed_usdg
    INTO available, committed
    FROM abc_private.treasury_state WHERE singleton = true;
  IF available <> 200 OR committed <> 800 THEN
    RAISE EXCEPTION 'Concurrent reservation overcommitted treasury: available %, committed %', available, committed;
  END IF;
END $$;
SQL

# Submit the same finalized on-chain receipt concurrently twice. The unique
# chain/tx/log key plus INSERT ... RETURNING makes treasury credit single-apply.
receipt_sql="WITH inserted AS (
  INSERT INTO abc_private.creator_fee_receipts
    (chain_id, transaction_hash, log_index, recipient_wallet, fee_bps,
     gross_trade_usdg_atomic, amount_usdg_atomic,
     eligible_abc_trade, finalized, block_number)
  VALUES ('4663', '0xabc-ci-duplicate-receipt', 7, '0xabcprojectwallet',
          300, 10000, 300, true, true, 12345)
  ON CONFLICT (chain_id, transaction_hash, log_index) DO NOTHING
  RETURNING amount_usdg_atomic
), applied AS (
  UPDATE abc_private.treasury_state t
  SET creator_fees_received_usdg = t.creator_fees_received_usdg + i.amount_usdg_atomic,
      buyback_available_usdg = t.buyback_available_usdg + i.amount_usdg_atomic,
      updated_at = now()
  FROM inserted i
  WHERE t.singleton = true
  RETURNING 1
)
SELECT count(*) FROM applied;"
"${PSQL[@]}" -Atc "$receipt_sql" > /tmp/abc-receipt-a.out &
pid_a=$!
"${PSQL[@]}" -Atc "$receipt_sql" > /tmp/abc-receipt-b.out &
pid_b=$!
wait "$pid_a"
wait "$pid_b"

"${PSQL[@]}" <<'SQL'
DO $$
DECLARE receipts integer; fees numeric(78,0); available numeric(78,0); committed numeric(78,0);
BEGIN
  SELECT count(*) INTO receipts FROM abc_private.creator_fee_receipts
  WHERE chain_id = '4663' AND transaction_hash = '0xabc-ci-duplicate-receipt' AND log_index = 7;
  SELECT creator_fees_received_usdg, buyback_available_usdg, buyback_committed_usdg
    INTO fees, available, committed
    FROM abc_private.treasury_state WHERE singleton = true;
  IF receipts <> 1 OR fees <> 300 OR available <> 500 OR committed <> 800 THEN
    RAISE EXCEPTION 'Duplicate receipt was not idempotent: receipts %, fees %, available %, committed %',
      receipts, fees, available, committed;
  END IF;
END $$;
SQL

# Two concurrent quote requests for the same wallet: each requests 60
# against a configurable 100-unit rolling cap. The trader-row lock must allow
# exactly one quote and reject the other after it observes the committed quote.
wallet='0x0000000000000000000000000000000000000001'
"${PSQL[@]}" <<'SQL'
INSERT INTO abc_private.traders(wallet_address)
VALUES ('0x0000000000000000000000000000000000000001');
INSERT INTO abc_private.queue_entries(trader_id, waiting_period_ms, idempotency_key)
SELECT id, 3600000, 'wallet-limit-ci-entry'
FROM abc_private.traders
WHERE wallet_address = '0x0000000000000000000000000000000000000001';
SQL

wallet_sql="database/tests/reserve-wallet-quote.sql"
"${PSQL[@]}" -At -v wallet="$wallet" -v amount=60 -v wallet_limit=100 -f "$wallet_sql" > /tmp/abc-wallet-a.out &
pid_a=$!
"${PSQL[@]}" -At -v wallet="$wallet" -v amount=60 -v wallet_limit=100 -f "$wallet_sql" > /tmp/abc-wallet-b.out &
pid_b=$!
wait "$pid_a"
wait "$pid_b"

accepted=$(cat /tmp/abc-wallet-a.out /tmp/abc-wallet-b.out | grep -c '^t
 || true)
rejected=$(cat /tmp/abc-wallet-a.out /tmp/abc-wallet-b.out | grep -c '^f
 || true)
if [[ "$accepted" -ne 1 || "$rejected" -ne 1 ]]; then
  echo "Expected one accepted and one rejected wallet quote; got accepted=$accepted rejected=$rejected"
  cat /tmp/abc-wallet-a.out /tmp/abc-wallet-b.out
  exit 1
fi

"${PSQL[@]}" <<'SQL'
DO $
DECLARE quote_count integer; total_purchase numeric(78,0);
BEGIN
  SELECT count(*), COALESCE(sum(q.purchase_cost_usdg_atomic), 0)
    INTO quote_count, total_purchase
    FROM abc_private.quotes q
    JOIN abc_private.traders t ON t.id = q.trader_id
   WHERE t.wallet_address = '0x0000000000000000000000000000000000000001';
  IF quote_count <> 1 OR total_purchase <> 60 THEN
    RAISE EXCEPTION 'Wallet cap concurrency failed: quotes %, reserved purchase total %', quote_count, total_purchase;
  END IF;
END $;
SQL

echo "PostgreSQL schema, treasury concurrency, duplicate receipt, and wallet-cap concurrency tests passed."
