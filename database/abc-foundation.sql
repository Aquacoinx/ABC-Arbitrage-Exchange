-- ABC-only persistent foundation. No NBD/NBB identifiers or integrations.
-- All amounts are unsigned atomic-unit integers stored as NUMERIC(78,0).
-- Token decimals and contract/pool identifiers intentionally remain unset.

create schema if not exists abc_private;
revoke all on schema abc_private from public;

create table if not exists abc_private.traders (
  id uuid primary key default gen_random_uuid(),
  wallet_address text not null unique,
  status text not null default 'ACTIVE'
    check (status in ('ACTIVE', 'SUSPENDED', 'CLOSED')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (wallet_address = lower(wallet_address) and length(wallet_address) between 20 and 128)
);

create table if not exists abc_private.queue_entries (
  id uuid primary key default gen_random_uuid(),
  trader_id uuid not null references abc_private.traders(id),
  status text not null default 'QUEUED'
    check (status in ('QUEUED', 'WAITING', 'ANALYSIS', 'QUOTED', 'CANCELLED', 'NO_SHOW', 'EXPIRED', 'COMPLETED')),
  enqueued_at timestamptz not null default now(),
  waiting_period_ms bigint not null check (waiting_period_ms >= 0),
  waiting_started_at timestamptz,
  analysis_started_at timestamptz,
  completed_at timestamptz,
  cooldown_until timestamptz,
  idempotency_key text not null unique,
  created_at timestamptz not null default now(),
  check (completed_at is null or completed_at >= enqueued_at)
);

create unique index if not exists queue_one_active_entry_per_trader
  on abc_private.queue_entries(trader_id)
  where status in ('QUEUED', 'WAITING', 'ANALYSIS', 'QUOTED');

create index if not exists queue_fifo_order
  on abc_private.queue_entries(enqueued_at, id)
  where status in ('QUEUED', 'WAITING');

create table if not exists abc_private.treasury_state (
  singleton boolean primary key default true check (singleton),
  creator_fees_received_usdg numeric(78,0) not null default 0 check (creator_fees_received_usdg >= 0),
  buyback_available_usdg numeric(78,0) not null default 0 check (buyback_available_usdg >= 0),
  buyback_committed_usdg numeric(78,0) not null default 0 check (buyback_committed_usdg >= 0),
  updated_at timestamptz not null default now()
);

insert into abc_private.treasury_state(singleton)
values (true)
on conflict (singleton) do nothing;

create table if not exists abc_private.creator_fee_receipts (
  id uuid primary key default gen_random_uuid(),
  chain_id text not null,
  transaction_hash text not null,
  log_index integer not null check (log_index >= 0),
  recipient_wallet text not null,
  fee_bps integer not null default 300 check (fee_bps = 300),
  amount_usdg_atomic numeric(78,0) not null check (amount_usdg_atomic > 0),
  eligible_abc_trade boolean not null check (eligible_abc_trade),
  finalized boolean not null check (finalized),
  block_number numeric(78,0) not null check (block_number >= 0),
  observed_at timestamptz not null default now(),
  unique (chain_id, transaction_hash, log_index)
);

create table if not exists abc_private.quotes (
  id uuid primary key default gen_random_uuid(),
  queue_entry_id uuid not null references abc_private.queue_entries(id),
  trader_id uuid not null references abc_private.traders(id),
  status text not null default 'ISSUED'
    check (status in ('ISSUED', 'ACCEPTED', 'EXPIRED', 'CANCELLED', 'SETTLED')),
  purchase_cost_usdg_atomic numeric(78,0) not null check (purchase_cost_usdg_atomic > 0),
  buyback_amount_usdg_atomic numeric(78,0) not null check (buyback_amount_usdg_atomic > 0),
  abc_quantity_atomic numeric(78,0) not null check (abc_quantity_atomic > 0),
  execution_costs_usdg_atomic numeric(78,0) not null default 0 check (execution_costs_usdg_atomic >= 0),
  net_return_usdg_atomic numeric(78,0) not null,
  net_return_bps integer not null,
  issued_at timestamptz not null default now(),
  expires_at timestamptz not null,
  analysis_evidence jsonb not null,
  unique (id, trader_id),
  check (expires_at > issued_at)
);

create index if not exists quotes_expiry
  on abc_private.quotes(expires_at)
  where status = 'ISSUED';

create table if not exists abc_private.quote_reservations (
  id uuid primary key default gen_random_uuid(),
  quote_id uuid not null unique references abc_private.quotes(id),
  amount_usdg_atomic numeric(78,0) not null check (amount_usdg_atomic > 0),
  status text not null default 'ACTIVE'
    check (status in ('ACTIVE', 'RELEASED', 'CONSUMED')),
  created_at timestamptz not null default now(),
  resolved_at timestamptz
);

create table if not exists abc_private.treasury_ledger (
  id uuid primary key default gen_random_uuid(),
  journal_id uuid not null,
  account text not null
    check (account in ('CREATOR_FEES_RECEIVED', 'BUYBACK_AVAILABLE', 'BUYBACK_COMMITTED')),
  delta_usdg_atomic numeric(78,0) not null check (delta_usdg_atomic <> 0),
  event_type text not null
    check (event_type in ('CREATOR_FEE_RECEIPT', 'QUOTE_RESERVATION', 'RESERVATION_RELEASE', 'BUYBACK_SETTLEMENT', 'RESERVE_ALLOCATION')),
  reference_id uuid not null,
  idempotency_key text not null unique,
  created_at timestamptz not null default now()
);

create index if not exists treasury_ledger_journal
  on abc_private.treasury_ledger(journal_id, account);

create table if not exists abc_private.settlements (
  id uuid primary key default gen_random_uuid(),
  quote_id uuid not null unique references abc_private.quotes(id),
  trader_id uuid not null references abc_private.traders(id),
  transaction_hash text not null,
  log_index integer not null check (log_index >= 0),
  usdg_paid_atomic numeric(78,0) not null check (usdg_paid_atomic > 0),
  abc_received_atomic numeric(78,0) not null check (abc_received_atomic > 0),
  finalized boolean not null check (finalized),
  settled_at timestamptz not null default now(),
  unique (transaction_hash, log_index)
);

-- Concurrency contract (caller executes each block in one DB transaction):
-- 1. Lock the singleton treasury row: SELECT ... FOR UPDATE.
-- 2. Reserve only with a conditional UPDATE:
--    UPDATE abc_private.treasury_state
--       SET buyback_available_usdg = buyback_available_usdg - :amount,
--           buyback_committed_usdg = buyback_committed_usdg + :amount,
--           updated_at = now()
--     WHERE singleton = true AND buyback_available_usdg >= :amount
--     RETURNING singleton;
--    Zero returned rows means insufficient reserve; abort the transaction.
-- 3. Insert quote, ACTIVE quote_reservations row and the corresponding ledger rows
--    before commit. A unique quote_id/idempotency_key prevents duplicate reservation.
-- 4. For a finalized creator-fee receipt, insert with ON CONFLICT DO NOTHING
--    RETURNING id; only when a row is returned may the same transaction increment
--    creator_fees_received_usdg and buyback_available_usdg and append ledger rows.
-- 5. Release/consume reservations by locking the reservation row and changing
--    ACTIVE to RELEASED/CONSUMED conditionally. Only the transaction that changes
--    one row may move committed reserve and append the corresponding ledger rows.
--
-- No database functions, triggers, workers, public API grants, or RLS policies are
-- created here. This schema is private by default; backend access must be granted
-- explicitly after the ABC database environment and auth model are selected.
