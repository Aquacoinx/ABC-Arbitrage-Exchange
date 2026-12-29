create table if not exists abc_private.participant_cycles (
  id uuid primary key default gen_random_uuid(),
  trader_id uuid not null references abc_private.traders(id),
  wallet_address text not null,
  status text not null default 'PURCHASE_VERIFIED'
    check (status in ('PURCHASE_VERIFIED','HOLD_ELIGIBLE','RETURN_QUOTED','PAYOUT_QUEUED','SETTLED','CANCELLED','REJECTED')),
  purchase_tx_hash text not null unique check (purchase_tx_hash ~ '^0x[0-9a-f]{64}$'),
  purchase_block_number bigint not null check (purchase_block_number > 0),
  purchase_block_timestamp timestamptz not null,
  purchase_swap_log_index integer not null check (purchase_swap_log_index >= 0),
  purchase_abc_log_index integer not null check (purchase_abc_log_index >= 0),
  purchase_usdg_log_indices integer[] not null default '{}',
  purchase_cost_usdg_atomic numeric(78,0) not null check (purchase_cost_usdg_atomic > 0),
  abc_acquired_atomic numeric(78,0) not null check (abc_acquired_atomic > 0),
  purchase_gas_cost_wei numeric(78,0) not null check (purchase_gas_cost_wei > 0),
  purchase_execution_cost_usdg_atomic numeric(78,0) not null check (purchase_execution_cost_usdg_atomic >= 0),
  hold_eligible_at timestamptz not null,
  return_quote_expires_at timestamptz,
  selected_wait_band text check (selected_wait_band in ('1_6_HOURS','6_12_HOURS','12_18_HOURS','18_24_HOURS')),
  estimated_settlement_wait_ms bigint check (estimated_settlement_wait_ms between 3600000 and 86400000),
  return_bps integer check (return_bps between 200 and 500),
  additional_return_usdg_atomic numeric(78,0) check (additional_return_usdg_atomic >= 0),
  total_payout_usdg_atomic numeric(78,0) check (total_payout_usdg_atomic > 0),
  execution_cost_reserve_usdg_atomic numeric(78,0) check (execution_cost_reserve_usdg_atomic >= 0),
  reserved_usdg_atomic numeric(78,0) check (reserved_usdg_atomic > 0),
  quote_evidence jsonb,
  return_tx_hash text unique check (return_tx_hash is null or return_tx_hash ~ '^0x[0-9a-f]{64}$'),
  return_log_index integer check (return_log_index is null or return_log_index >= 0),
  abc_returned_atomic numeric(78,0) check (abc_returned_atomic is null or abc_returned_atomic > 0),
  return_block_number bigint check (return_block_number is null or return_block_number > 0),
  return_block_timestamp timestamptz,
  return_gas_cost_wei numeric(78,0),
  return_execution_cost_usdg_atomic numeric(78,0),
  payout_queue_entered_at timestamptz,
  estimated_payout_at timestamptz,
  payout_tx_hash text unique check (payout_tx_hash is null or payout_tx_hash ~ '^0x[0-9a-f]{64}$'),
  payout_log_index integer check (payout_log_index is null or payout_log_index >= 0),
  actual_payout_usdg_atomic numeric(78,0),
  settled_at timestamptz,
  created_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz not null default clock_timestamp(),
  check (wallet_address = lower(wallet_address)),
  check (hold_eligible_at >= purchase_block_timestamp + interval '1 hour'),
  check (
    status not in ('RETURN_QUOTED','PAYOUT_QUEUED','SETTLED','CANCELLED')
    or (selected_wait_band is not null and return_bps is not null
        and additional_return_usdg_atomic is not null and total_payout_usdg_atomic is not null
        and reserved_usdg_atomic is not null)
  ),
  check (
    status not in ('PAYOUT_QUEUED','SETTLED','CANCELLED')
    or (return_tx_hash is not null and return_block_number is not null
        and return_block_timestamp is not null and payout_queue_entered_at is not null)
  ),
  check (status <> 'SETTLED' or (payout_tx_hash is not null and actual_payout_usdg_atomic is not null and settled_at is not null))
);

create index if not exists participant_cycles_payout_queue
  on abc_private.participant_cycles(payout_queue_entered_at, id)
  where status = 'PAYOUT_QUEUED';

create index if not exists participant_cycles_trader_history
  on abc_private.participant_cycles(trader_id, created_at desc);

alter table abc_private.participant_cycles enable row level security;
revoke all on abc_private.participant_cycles from public, anon, authenticated;
