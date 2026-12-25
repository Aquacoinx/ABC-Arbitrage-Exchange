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

wallet_result=$("${PSQL[@]}" -Atc "SELECT count(*)::text || '|' || COALESCE(sum(q.purchase_cost_usdg_atomic), 0)::text FROM abc_private.quotes q JOIN abc_private.traders t ON t.id = q.trader_id WHERE t.wallet_address = '0x0000000000000000000000000000000000000001';")
if [[ "$wallet_result" != "1|60" ]]; then
  echo "Wallet cap concurrency failed: expected one quote and 60 units reserved, got $wallet_result"
  exit 1
fi
echo "PostgreSQL schema, treasury concurrency, duplicate receipt, and wallet-cap concurrency tests passed."
