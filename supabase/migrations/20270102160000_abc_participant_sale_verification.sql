-- Persist independently verified participant ABC-to-USDG sale receipts.
alter table abc_private.participant_abc_cycle_state
  add column if not exists return_block_number bigint,
  add column if not exists return_block_timestamp timestamptz,
  add column if not exists sale_transaction_hash text,
  add column if not exists sale_log_index integer,
  add column if not exists sale_abc_spent_atomic numeric(78,0),
  add column if not exists sale_usdg_received_atomic numeric(78,0),
  add column if not exists sale_execution_cost_usdg_atomic numeric(78,0),
  add column if not exists sale_block_number bigint,
  add column if not exists sale_block_timestamp timestamptz,
  add column if not exists sale_verified_at timestamptz;

create unique index if not exists participant_abc_cycle_sale_tx_log_uidx
  on abc_private.participant_abc_cycle_state(sale_transaction_hash,sale_log_index)
  where sale_transaction_hash is not null;
