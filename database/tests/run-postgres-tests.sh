#!/usr/bin/env bash
set -euo pipefail

: "${PGHOST:?PGHOST is required}"
: "${PGUSER:?PGUSER is required}"
: "${PGDATABASE:?PGDATABASE is required}"
: "${PGPASSWORD:?PGPASSWORD is required}"

export PGPORT="${PGPORT:-5432}"
PSQL=(psql -X -v ON_ERROR_STOP=1)

"${PSQL[@]}" -f database/abc-foundation.sql
# Create the browser-facing roles before applying migrations that revoke their access.
"${PSQL[@]}" <<'SQL'
CREATE ROLE anon NOLOGIN;
CREATE ROLE authenticated NOLOGIN;
CREATE ROLE service_role NOLOGIN BYPASSRLS;
SQL

# Apply the same settlement and creator-fee schema extensions used by the live integration branch.
"${PSQL[@]}" -f supabase/migrations/20261226165740_settlement_intents_and_actual_costs.sql
"${PSQL[@]}" -f supabase/migrations/20261226165745_creator_fee_reconciliation.sql
"${PSQL[@]}" -f supabase/migrations/20261226165749_private_ledger_rls_hardening.sql
"${PSQL[@]}" -f supabase/migrations/20261226165949_private_ledger_browser_deny_policies.sql
"${PSQL[@]}" -f supabase/migrations/20261226193912_admin_audit_events.sql
"${PSQL[@]}" -f supabase/migrations/20261226193915_service_role_least_privilege.sql
"${PSQL[@]}" -f supabase/migrations/20261226194056_index_private_ledger_foreign_keys.sql
"${PSQL[@]}" -f supabase/migrations/20261228110216_execution_journal.sql
"${PSQL[@]}" -f supabase/migrations/20261228110236_execution_journal_state_consistency.sql
"${PSQL[@]}" -f supabase/migrations/20261229025208_execution_journal_request_payload.sql
"${PSQL[@]}" -f supabase/migrations/20261229025221_execution_journal_payload_immutable.sql
"${PSQL[@]}" -f supabase/migrations/20261229025226_execution_receipt_reconciliations.sql
"${PSQL[@]}" -f supabase/migrations/20261229025232_execution_receipt_evidence_immutable.sql
"${PSQL[@]}" -f supabase/migrations/20261229030308_execution_receipt_security_search_path.sql
"${PSQL[@]}" -f supabase/migrations/20261229014920_participant_cycle_lifecycle.sql
"${PSQL[@]}" -f supabase/migrations/20261229015628_participant_cycle_economic_constraints.sql
"${PSQL[@]}" -f supabase/migrations/20261229015913_participant_cycle_principal_only_cancellation.sql
"${PSQL[@]}" -f supabase/migrations/20261229020515_participant_cycle_terminal_reserve_release.sql
"${PSQL[@]}" -f supabase/migrations/20261229021232_cycle_referral_rewards_and_payout_costs.sql
"${PSQL[@]}" -f supabase/migrations/20261229104725_execution_tables_browser_deny_policies.sql
"${PSQL[@]}" -f supabase/migrations/20261230170000_accrued_buyback_budget.sql
"${PSQL[@]}" -f supabase/migrations/20261230180000_accrued_buyback_ledger_accounts.sql
"${PSQL[@]}" -f supabase/migrations/20270102090000_execution_journal_dead_state.sql
"${PSQL[@]}" -f supabase/migrations/20270102090000_treasury_market_buyback_legs.sql
"${PSQL[@]}" -f supabase/migrations/20270102130000_abc_inventory_participant_lifecycle.sql
"${PSQL[@]}" -f supabase/migrations/20270102143000_abc_manual_return_wallet_funding.sql
"${PSQL[@]}" -f supabase/migrations/20270102150000_abc_return_quote_reservations.sql
"${PSQL[@]}" -f supabase/migrations/20270102160000_abc_participant_sale_verification.sql
browser_policy_count=$("${PSQL[@]}" -Atc "SELECT count(*) FROM pg_policies WHERE schemaname='abc_private' AND policyname='abc_private_deny_browser_access';")
if [[ "$browser_policy_count" != "18" ]]; then
  echo "Expected 18 explicit browser-deny policies, found: $browser_policy_count"
  exit 1
fi

# Verify every table in the private ledger has RLS enabled after hardening.
rls_disabled=$("${PSQL[@]}" -Atc "SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='abc_private' AND c.relkind='r' AND NOT c.relrowsecurity;")
if [[ "$rls_disabled" != "0" ]]; then
  echo "Private ABC tables without RLS: $rls_disabled"
  exit 1
fi

service_role_access=$("${PSQL[@]}" -Atc "SELECT has_schema_privilege('service_role','abc_private','USAGE') || '|' || has_table_privilege('service_role','abc_private.settlement_intents','SELECT') || '|' || has_table_privilege('service_role','abc_private.creator_fee_claim_receipts','SELECT');")
if [[ "$service_role_access" != "true|true|true" ]]; then
  echo "Service-role private settlement/claim access is incomplete: $service_role_access"
  exit 1
fi

service_role_least_privilege=$("${PSQL[@]}" -Atc "SELECT
  has_table_privilege('service_role','abc_private.settlement_intents','SELECT') || '|' ||
  has_table_privilege('service_role','abc_private.settlement_intents','INSERT') || '|' ||
  has_table_privilege('service_role','abc_private.settlement_intents','UPDATE') || '|' ||
  has_table_privilege('service_role','abc_private.settlement_intents','DELETE') || '|' ||
  has_table_privilege('service_role','abc_private.settlement_intents','TRUNCATE') || '|' ||
  has_table_privilege('service_role','abc_private.creator_fee_claim_receipts','SELECT') || '|' ||
  has_table_privilege('service_role','abc_private.creator_fee_claim_receipts','INSERT') || '|' ||
  has_table_privilege('service_role','abc_private.creator_fee_claim_receipts','UPDATE') || '|' ||
  has_table_privilege('service_role','abc_private.creator_fee_claim_receipts','DELETE') || '|' ||
  has_table_privilege('service_role','abc_private.creator_fee_scan_state','SELECT') || '|' ||
  has_table_privilege('service_role','abc_private.creator_fee_scan_state','INSERT') || '|' ||
  has_table_privilege('service_role','abc_private.creator_fee_scan_state','UPDATE') || '|' ||
  has_table_privilege('service_role','abc_private.creator_fee_scan_state','DELETE');")
if [[ "$service_role_least_privilege" != "true|true|true|false|false|true|true|false|false|true|false|true|false" ]]; then
  echo "Service-role grants exceed or fail required least privilege: $service_role_least_privilege"
  exit 1
fi

audit_access=$("${PSQL[@]}" -Atc "SELECT has_table_privilege('service_role','abc_private.admin_audit_events','INSERT') || '|' || has_table_privilege('service_role','abc_private.admin_audit_events','SELECT') || '|' || has_table_privilege('service_role','abc_private.admin_audit_events','UPDATE') || '|' || has_table_privilege('service_role','abc_private.admin_audit_events','DELETE');")
if [[ "$audit_access" != "true|true|false|false" ]]; then
  echo "Admin audit access is not append-only: $audit_access"
  exit 1
fi

# The privileged audit log accepts inserts but rejects mutation and truncation.
"${PSQL[@]}" <<'SQL'
SET ROLE service_role;
INSERT INTO abc_private.admin_audit_events(action,actor_type,outcome,metadata)
VALUES ('CREATOR_FEE_STATUS','CENTRAL_WALLET','SUCCEEDED','{"test":true}'::jsonb);
RESET ROLE;
SQL
audit_rows=$("${PSQL[@]}" -Atc "SELECT count(*) FROM abc_private.admin_audit_events WHERE metadata @> '{\"test\":true}'::jsonb;")
if [[ "$audit_rows" != "1" ]]; then
  echo "Service role could not append the audit event"
  exit 1
fi
if "${PSQL[@]}" -c "UPDATE abc_private.admin_audit_events SET metadata='{}'::jsonb WHERE metadata @> '{\"test\":true}'::jsonb;" >/tmp/abc-audit-update.out 2>&1; then
  echo "Append-only audit table unexpectedly allowed UPDATE"
  exit 1
fi
if "${PSQL[@]}" -c "DELETE FROM abc_private.admin_audit_events WHERE metadata @> '{\"test\":true}'::jsonb;" >/tmp/abc-audit-delete.out 2>&1; then
  echo "Append-only audit table unexpectedly allowed DELETE"
  exit 1
fi
if "${PSQL[@]}" -c "TRUNCATE abc_private.admin_audit_events;" >/tmp/abc-audit-truncate.out 2>&1; then
  echo "Append-only audit table unexpectedly allowed TRUNCATE"
  exit 1
fi

# Verify the private schema cannot be reached by browser-facing roles.
schema_usage=$("${PSQL[@]}" -Atc "SELECT has_schema_privilege('anon','abc_private','USAGE') OR has_schema_privilege('authenticated','abc_private','USAGE');")
table_read=$("${PSQL[@]}" -Atc "SELECT has_table_privilege('anon','abc_private.traders','SELECT') OR has_table_privilege('authenticated','abc_private.traders','SELECT');")
if [[ "$schema_usage" != "f" || "$table_read" != "f" ]]; then
  echo "Private-schema access leaked to anon/authenticated roles: schema=$schema_usage table=$table_read"
  exit 1
fi

# Start each test from a known isolated state.
"${PSQL[@]}" <<'SQL'
TRUNCATE abc_private.participant_cycles, abc_private.settlements, abc_private.treasury_ledger,
  abc_private.quote_reservations, abc_private.quotes,
  abc_private.creator_fee_receipts, abc_private.queue_entries,
  abc_private.traders RESTART IDENTITY CASCADE;
UPDATE abc_private.treasury_state
SET creator_fees_received_usdg = 0,
    buyback_available_usdg = 1000,
    buyback_committed_usdg = 0,
    buyback_spent_usdg = 0,
    operations_retained_usdg = 0
WHERE singleton = true;
SQL

# Two concurrent treasury reservations against 1,000 units:
# exactly one 800-unit reservation must succeed.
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

treasury_result=$("${PSQL[@]}" -Atc "SELECT buyback_available_usdg::text || '|' || buyback_committed_usdg::text FROM abc_private.treasury_state WHERE singleton = true;")
if [[ "$treasury_result" != "200|800" ]]; then
  echo "Treasury concurrency failed: expected 200|800, got $treasury_result"
  exit 1
fi

# Submit one finalized on-chain receipt concurrently twice. The unique
# chain/tx/log identity plus INSERT ... RETURNING makes treasury credit single-apply.
receipt_sql="WITH inserted AS (
  INSERT INTO abc_private.creator_fee_receipts
    (chain_id, transaction_hash, log_index, recipient_wallet, fee_bps,
     total_fee_bps, pons_protocol_fee_bps, gross_trade_usdg_atomic, amount_usdg_atomic,
     eligible_abc_trade, finalized, block_number)
  VALUES ('4663', '0xabc-ci-duplicate-receipt', 7, '0xabcprojectwallet',
          270, 300, 30, 10000, 270, true, true, 12345)
  ON CONFLICT (chain_id, transaction_hash, log_index) DO NOTHING
  RETURNING amount_usdg_atomic
), applied AS (
  UPDATE abc_private.treasury_state t
  SET creator_fees_received_usdg = t.creator_fees_received_usdg + i.amount_usdg_atomic,
      buyback_available_usdg = t.buyback_available_usdg + (i.amount_usdg_atomic * 8000 / 10000),
      operations_retained_usdg = t.operations_retained_usdg + (i.amount_usdg_atomic - (i.amount_usdg_atomic * 8000 / 10000)),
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

receipt_result=$("${PSQL[@]}" -Atc "SELECT (SELECT count(*) FROM abc_private.creator_fee_receipts WHERE chain_id='4663' AND transaction_hash='0xabc-ci-duplicate-receipt' AND log_index=7)::text || '|' || creator_fees_received_usdg::text || '|' || buyback_available_usdg::text || '|' || buyback_committed_usdg::text || '|' || operations_retained_usdg::text FROM abc_private.treasury_state WHERE singleton=true;")
if [[ "$receipt_result" != "1|270|416|800|54" ]]; then
  echo "Duplicate receipt idempotency failed: expected 1|270|416|800|54, got $receipt_result"
  exit 1
fi

# Two concurrent quote requests for one wallet: each requests 60 against a
# configurable 100-unit rolling cap. Only one may insert a quote.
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
"${PSQL[@]}" -At -v wallet="$wallet" -v amount=60 -v buyback_amount=60 -v wallet_limit=100 -f "$wallet_sql" > /tmp/abc-wallet-a.out &
pid_a=$!
"${PSQL[@]}" -At -v wallet="$wallet" -v amount=60 -v buyback_amount=60 -v wallet_limit=100 -f "$wallet_sql" > /tmp/abc-wallet-b.out &
pid_b=$!
wait "$pid_a"
wait "$pid_b"

accepted=$(cat /tmp/abc-wallet-a.out /tmp/abc-wallet-b.out | grep -c '^t' || true)
rejected=$(cat /tmp/abc-wallet-a.out /tmp/abc-wallet-b.out | grep -c '^f' || true)
if [[ "$accepted" -ne 1 || "$rejected" -ne 1 ]]; then
  echo "Wallet cap concurrency failed: expected accepted=1 rejected=1, got accepted=$accepted rejected=$rejected"
  cat /tmp/abc-wallet-a.out /tmp/abc-wallet-b.out
  exit 1
fi

wallet_result=$("${PSQL[@]}" -Atc "SELECT (SELECT count(*)::text || '|' || COALESCE(sum(q.purchase_cost_usdg_atomic), 0)::text FROM abc_private.quotes q JOIN abc_private.traders t ON t.id = q.trader_id WHERE t.wallet_address = '$wallet') || '|' || (SELECT count(*)::text FROM abc_private.quote_reservations qr JOIN abc_private.quotes q ON q.id = qr.quote_id JOIN abc_private.traders t ON t.id = q.trader_id WHERE t.wallet_address = '$wallet') || '|' || (SELECT count(*)::text FROM abc_private.treasury_ledger l JOIN abc_private.quotes q ON q.id = l.reference_id JOIN abc_private.traders t ON t.id = q.trader_id WHERE t.wallet_address = '$wallet' AND l.event_type = 'QUOTE_RESERVATION') || '|' || buyback_available_usdg::text || '|' || buyback_committed_usdg::text FROM abc_private.treasury_state WHERE singleton=true;")
if [[ "$wallet_result" != "1|60|1|2|356|860" ]]; then
  echo "Wallet cap/treasury atomicity failed: expected 1|60|1|2|356|860, got $wallet_result"
  exit 1
fi

echo "PostgreSQL schema, treasury concurrency, duplicate receipt, and wallet-cap concurrency tests passed."

# The shell concurrency tests intentionally leave a queued fixture behind.
# Clear all shell fixtures so the TypeScript suite starts from an isolated DB.
"${PSQL[@]}" <<'SQL'
TRUNCATE abc_private.participant_cycles, abc_private.settlements, abc_private.treasury_ledger,
  abc_private.quote_reservations, abc_private.quotes,
  abc_private.creator_fee_receipts, abc_private.queue_entries,
  abc_private.traders RESTART IDENTITY CASCADE;
UPDATE abc_private.treasury_state
SET creator_fees_received_usdg = 0,
    buyback_available_usdg = 0,
    buyback_committed_usdg = 0,
    buyback_spent_usdg = 0,
    operations_retained_usdg = 0
WHERE singleton = true;
SQL

# Exercise the same PostgreSQL transaction through the TypeScript runtime service.
npm run test:postgres
