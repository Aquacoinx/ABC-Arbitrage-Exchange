-- ABC-denominated participant settlement and Treasury inventory.
-- The existing USDG cycle schema remains for historical records only.
create table if not exists abc_private.treasury_abc_inventory_ledger (
  id bigserial primary key,
  event_key text not null unique check (length(event_key) between 16 and 180),
  inventory_bucket text not null check (inventory_bucket in ('TREASURY','PARTICIPANT_CUSTODY')),
  direction text not null check (direction in ('CREDIT','DEBIT')),
  source_type text not null check (source_type in ('MARKET_BUYBACK','PARTICIPANT_DEPOSIT','PARTICIPANT_RETURN','CANCELLATION_REFUND')),
  cycle_id uuid references abc_private.participant_cycles(id) on delete restrict,
  buyback_cycle_id uuid references abc_private.participant_cycle_market_buybacks(cycle_id) on delete restrict,
  amount_abc_atomic numeric(78,0) not null check (amount_abc_atomic > 0),
  transaction_hash text not null check (transaction_hash ~ '^0x[0-9a-f]{64}$'),
  log_index integer not null check (log_index >= 0),
  block_number bigint not null check (block_number > 0),
  block_timestamp timestamptz not null,
  created_at timestamptz not null default clock_timestamp(),
  unique(transaction_hash,log_index),
  check (
    (source_type='MARKET_BUYBACK' and inventory_bucket='TREASURY' and direction='CREDIT' and cycle_id is null and buyback_cycle_id is not null)
    or (source_type='PARTICIPANT_DEPOSIT' and inventory_bucket='PARTICIPANT_CUSTODY' and direction='CREDIT' and cycle_id is not null and buyback_cycle_id is null)
    or (source_type='PARTICIPANT_RETURN' and inventory_bucket='TREASURY' and direction='DEBIT' and cycle_id is not null and buyback_cycle_id is null)
    or (source_type='CANCELLATION_REFUND' and inventory_bucket='PARTICIPANT_CUSTODY' and direction='DEBIT' and cycle_id is not null and buyback_cycle_id is null)
  )
);
create index if not exists treasury_abc_inventory_bucket_idx
  on abc_private.treasury_abc_inventory_ledger(inventory_bucket,direction,id);
create index if not exists treasury_abc_inventory_cycle_idx
  on abc_private.treasury_abc_inventory_ledger(cycle_id) where cycle_id is not null;

create table if not exists abc_private.participant_abc_cycle_state (
  cycle_id uuid primary key references abc_private.participant_cycles(id) on delete restrict,
  wallet_address text not null check (wallet_address=lower(wallet_address) and wallet_address ~ '^0x[0-9a-f]{40}$'),
  expires_at timestamptz not null,
  status text not null default 'HOLDING'
    check (status in ('HOLDING','DEPOSIT_REQUESTED','DEPOSIT_VERIFIED','RETURN_QUEUED','RETURN_SUBMITTED','SETTLED','CANCEL_REQUESTED','CANCEL_REFUND_QUEUED','CANCEL_REFUND_SUBMITTED','CANCELLED','REJECTED')),
  deposit_requested_at timestamptz,
  deposit_amount_abc_atomic numeric(78,0) check (deposit_amount_abc_atomic is null or deposit_amount_abc_atomic > 0),
  deposit_transaction_hash text check (deposit_transaction_hash is null or deposit_transaction_hash ~ '^0x[0-9a-f]{64}$'),
  deposit_log_index integer check (deposit_log_index is null or deposit_log_index >= 0),
  deposit_block_number bigint check (deposit_block_number is null or deposit_block_number > 0),
  deposit_block_timestamp timestamptz,
  return_amount_abc_atomic numeric(78,0) check (return_amount_abc_atomic is null or return_amount_abc_atomic > 0),
  return_transaction_hash text check (return_transaction_hash is null or return_transaction_hash ~ '^0x[0-9a-f]{64}$'),
  return_log_index integer check (return_log_index is null or return_log_index >= 0),
  cancellation_requested_at timestamptz,
  settled_at timestamptz,
  cancelled_at timestamptz,
  created_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz not null default clock_timestamp(),
  check (expires_at > created_at and expires_at <= created_at + interval '24 hours' and expires_at >= created_at + interval '1 hour'),
  check (deposit_requested_at is null or deposit_requested_at between expires_at - interval '1 hour' and expires_at),
  check (
    status not in ('DEPOSIT_VERIFIED','RETURN_QUEUED','RETURN_SUBMITTED','SETTLED','CANCEL_REFUND_QUEUED','CANCEL_REFUND_SUBMITTED','CANCELLED')
    or (deposit_amount_abc_atomic is not null and deposit_transaction_hash is not null and deposit_log_index is not null and deposit_block_number is not null and deposit_block_timestamp is not null)
  ),
  check (status not in ('RETURN_QUEUED','RETURN_SUBMITTED','SETTLED') or (return_amount_abc_atomic is not null and return_amount_abc_atomic > deposit_amount_abc_atomic)),
  check (status <> 'SETTLED' or (return_transaction_hash is not null and return_log_index is not null and settled_at is not null)),
  check (status <> 'CANCELLED' or (cancelled_at is not null and ((deposit_amount_abc_atomic is null and return_transaction_hash is null and return_log_index is null) or (deposit_amount_abc_atomic is not null and return_transaction_hash is not null and return_log_index is not null))))
);
create unique index if not exists participant_abc_deposit_event_idx
  on abc_private.participant_abc_cycle_state(deposit_transaction_hash,deposit_log_index)
  where deposit_transaction_hash is not null;
create unique index if not exists participant_abc_return_event_idx
  on abc_private.participant_abc_cycle_state(return_transaction_hash,return_log_index)
  where return_transaction_hash is not null;
create index if not exists participant_abc_deposit_due_idx
  on abc_private.participant_abc_cycle_state(expires_at,cycle_id) where status='HOLDING';

create table if not exists abc_private.participant_abc_inventory_reservations (
  cycle_id uuid primary key references abc_private.participant_abc_cycle_state(cycle_id) on delete restrict,
  amount_abc_atomic numeric(78,0) not null check (amount_abc_atomic > 0),
  status text not null default 'ACTIVE' check (status in ('ACTIVE','CONSUMED','RELEASED')),
  created_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz not null default clock_timestamp()
);
create index if not exists participant_abc_inventory_active_idx
  on abc_private.participant_abc_inventory_reservations(status) where status='ACTIVE';

alter table abc_private.treasury_abc_inventory_ledger enable row level security;
alter table abc_private.participant_abc_cycle_state enable row level security;
alter table abc_private.participant_abc_inventory_reservations enable row level security;
revoke all on abc_private.treasury_abc_inventory_ledger from public,anon,authenticated;
revoke all on abc_private.participant_abc_cycle_state from public,anon,authenticated;
revoke all on abc_private.participant_abc_inventory_reservations from public,anon,authenticated;
comment on table abc_private.treasury_abc_inventory_ledger is
  'Append-only finalized ABC token movements. Treasury-owned inventory and participant custody are separate buckets.';
comment on table abc_private.participant_abc_cycle_state is
  'ABC-denominated participant lifecycle with one-hour deposit request and exact-principal cancellation refunds.';
