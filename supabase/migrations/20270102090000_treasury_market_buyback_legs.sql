-- Add an auditable Treasury market-buyback leg without rewriting historical
-- participant-return records. The old participant-return path remains inactive;
-- new cycle orchestration will use this table as the prerequisite for payout.
create table if not exists abc_private.participant_cycle_market_buybacks (
  cycle_id uuid primary key references abc_private.participant_cycles(id) on delete restrict,
  status text not null default 'READY'
    check (status in ('READY','SUBMITTED','FINALIZED','REJECTED')),
  executor_wallet_address text not null
    check (executor_wallet_address = lower(executor_wallet_address)
      and executor_wallet_address ~ '^0x[0-9a-f]{40}$'),
  pool_id text not null
    check (pool_id = lower(pool_id) and pool_id ~ '^0x[0-9a-f]{64}$'),
  usdg_spend_limit_atomic numeric(78,0) not null check (usdg_spend_limit_atomic > 0),
  expected_abc_output_atomic numeric(78,0) not null check (expected_abc_output_atomic > 0),
  minimum_abc_output_atomic numeric(78,0) not null check (minimum_abc_output_atomic > 0),
  quote_evidence jsonb not null,
  execution_idempotency_key text not null unique
    check (length(execution_idempotency_key) between 16 and 160),
  transaction_hash text unique
    check (transaction_hash is null or transaction_hash ~ '^0x[0-9a-f]{64}$'),
  actual_usdg_spent_atomic numeric(78,0)
    check (actual_usdg_spent_atomic is null or actual_usdg_spent_atomic > 0),
  actual_abc_received_atomic numeric(78,0)
    check (actual_abc_received_atomic is null or actual_abc_received_atomic > 0),
  swap_log_index integer check (swap_log_index is null or swap_log_index >= 0),
  abc_transfer_log_index integer check (abc_transfer_log_index is null or abc_transfer_log_index >= 0),
  usdg_transfer_log_indices integer[] not null default '{}',
  block_number bigint check (block_number is null or block_number > 0),
  block_timestamp timestamptz,
  gas_cost_wei numeric(78,0) check (gas_cost_wei is null or gas_cost_wei > 0),
  execution_cost_usdg_atomic numeric(78,0)
    check (execution_cost_usdg_atomic is null or execution_cost_usdg_atomic >= 0),
  failure_code text,
  submitted_at timestamptz,
  finalized_at timestamptz,
  created_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz not null default clock_timestamp(),
  check (minimum_abc_output_atomic <= expected_abc_output_atomic),
  check (
    status not in ('SUBMITTED','FINALIZED')
    or (transaction_hash is not null and submitted_at is not null)
  ),
  check (
    status <> 'FINALIZED'
    or (actual_usdg_spent_atomic is not null
      and actual_abc_received_atomic >= minimum_abc_output_atomic
      and swap_log_index is not null
      and abc_transfer_log_index is not null
      and block_number is not null
      and block_timestamp is not null
      and gas_cost_wei is not null
      and execution_cost_usdg_atomic is not null
      and finalized_at is not null)
  )
);

create index if not exists participant_cycle_market_buybacks_reconcile
  on abc_private.participant_cycle_market_buybacks(status, submitted_at)
  where status = 'SUBMITTED';

alter table abc_private.participant_cycle_market_buybacks enable row level security;
revoke all on abc_private.participant_cycle_market_buybacks from public, anon, authenticated;
