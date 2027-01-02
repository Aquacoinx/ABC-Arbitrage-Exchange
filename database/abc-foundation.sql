-- ABC-only persistent foundation for the USDG <-> ABC participant flow.
-- Total trade fee is 300 bps: project revenue 270 bps, Pons protocol 30 bps.
-- All amounts are unsigned atomic-unit integers stored as NUMERIC(78,0).
-- Token decimals and contract/pool identifiers intentionally remain unset.

create schema if not exists abc_private;
revoke all on schema abc_private from public;

create table if not exists abc_private.traders (
  id uuid primary key default gen_random_uuid(),
  wallet_address text not null unique,
  auth_user_id uuid unique,
  status text not null default 'ACTIVE'
    check (status in ('ACTIVE', 'SUSPENDED', 'CLOSED')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (wallet_address = lower(wallet_address) and length(wallet_address) between 20 and 128)
);

alter table abc_private.traders add column if not exists auth_user_id uuid;
create unique index if not exists traders_auth_user_id_unique on abc_private.traders(auth_user_id) where auth_user_id is not null;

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
  unique (id, trader_id),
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
  buyback_spent_usdg numeric(78,0) not null default 0 check (buyback_spent_usdg >= 0),
  operations_retained_usdg numeric(78,0) not null default 0 check (operations_retained_usdg >= 0),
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
  fee_bps integer not null default 270 check (fee_bps = 270),
  total_fee_bps integer not null default 300 check (total_fee_bps = 300),
  pons_protocol_fee_bps integer not null default 30 check (pons_protocol_fee_bps = 30),
  gross_trade_usdg_atomic numeric(78,0) not null check (gross_trade_usdg_atomic > 0),
  amount_usdg_atomic numeric(78,0) not null check (amount_usdg_atomic > 0),
  eligible_abc_trade boolean not null check (eligible_abc_trade),
  finalized boolean not null check (finalized),
  block_number numeric(78,0) not null check (block_number >= 0),
  observed_at timestamptz not null default now(),
  unique (chain_id, transaction_hash, log_index)
);

create table if not exists abc_private.quotes (
  id uuid primary key default gen_random_uuid(),
  queue_entry_id uuid not null,
  trader_id uuid not null,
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
  unique (id, buyback_amount_usdg_atomic),
  foreign key (queue_entry_id, trader_id)
    references abc_private.queue_entries(id, trader_id),
  check (expires_at > issued_at)
);

create index if not exists quotes_expiry
  on abc_private.quotes(expires_at)
  where status = 'ISSUED';

-- Supports the per-trader rolling 24-hour purchase-notional lookup.
create index if not exists quotes_wallet_limit_window
  on abc_private.quotes(trader_id, issued_at desc)
  include (purchase_cost_usdg_atomic, status, expires_at)
  where status in ('ISSUED', 'ACCEPTED', 'SETTLED');

create table if not exists abc_private.quote_reservations (
  id uuid primary key default gen_random_uuid(),
  quote_id uuid not null,
  amount_usdg_atomic numeric(78,0) not null check (amount_usdg_atomic > 0),
  status text not null default 'ACTIVE'
    check (status in ('ACTIVE', 'RELEASED', 'CONSUMED')),
  created_at timestamptz not null default now(),
  resolved_at timestamptz,
  foreign key (quote_id, amount_usdg_atomic)
    references abc_private.quotes(id, buyback_amount_usdg_atomic)
);

create table if not exists abc_private.treasury_ledger (
  id uuid primary key default gen_random_uuid(),
  journal_id uuid not null,
  account text not null
    check (account in ('CREATOR_FEES_RECEIVED', 'BUYBACK_AVAILABLE', 'BUYBACK_COMMITTED', 'BUYBACK_SPENT', 'OPERATIONS_RETAINED')),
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
  quote_id uuid not null,
  trader_id uuid not null,
  transaction_hash text not null,
  log_index integer not null check (log_index >= 0),
  project_paid_usdg_atomic numeric(78,0) not null check (project_paid_usdg_atomic > 0),
  project_received_abc_atomic numeric(78,0) not null check (project_received_abc_atomic > 0),
  finalized boolean not null check (finalized),
  settled_at timestamptz not null default now(),
  foreign key (quote_id, trader_id) references abc_private.quotes(id, trader_id),
  unique (transaction_hash, log_index)
);

-- Concurrency contract (caller executes each block in one DB transaction):
-- 1. For quote issuance, lock the trader row FOR UPDATE first, then lock the
--    singleton treasury row FOR UPDATE. This is the global lock order for every
--    quote path. Fee-receipt ingestion that does not touch a trader locks only
--    the treasury row.
-- 2. Reserve only with a conditional UPDATE:
--    UPDATE abc_private.treasury_state
--       SET buyback_available_usdg = buyback_available_usdg - :amount,
--           buyback_committed_usdg = buyback_committed_usdg + :amount,
--           updated_at = now()
--     WHERE singleton = true AND buyback_available_usdg >= :amount
--     RETURNING singleton;
--    Zero returned rows means insufficient reserve; abort the transaction.
-- 3. Insert quote, ACTIVE quote_reservations row and corresponding ledger rows
--    before commit. The composite FK guarantees the reservation equals the
--    quote's promised USDG buyback amount.
-- 4. For each finalized eligible ABC trade fee receipt, record the gross USDG
--    trade notional and the actual finalized USDG receipt. Reconcile the received
--    amount against the 270-bps project fee calculation using the launchpad's documented
--    rounding rule before crediting treasury balances. Insert with ON CONFLICT
--    DO NOTHING RETURNING id; only a returned row may be credited, in the same
--    transaction, to prevent duplicate fee recognition.
-- 5. At completed buyback settlement, record USDG paid by the project and ABC
--    received by the project. Move the reservation from committed to spent;
--    do not count the buyback as creator-fee income or participant profit.
-- 6. Release/consume reservations by locking the reservation row and changing
--    ACTIVE to RELEASED/CONSUMED conditionally. Only the transaction that changes
--    one row may move committed reserve and append the corresponding ledger rows.
--
-- Treasury reconciliation:
--   creator_fees_received_usdg = sum(CREATOR_FEES_RECEIVED ledger deltas)
--   operations_retained_usdg = sum(OPERATIONS_RETAINED ledger deltas)
--   buyback_available_usdg, buyback_committed_usdg and buyback_spent_usdg
--   must reconcile to their respective ledger accounts. The ledger is the
--   auditable movement record; the state row is the concurrency control balance.
--
-- Wallet rolling-24-hour quote reservation protocol (same transaction):
-- 1. Run the transaction at READ COMMITTED isolation. Resolve the canonical
--    lower-case wallet to abc_private.traders.id and SELECT that trader row
--    FOR UPDATE. This is the per-wallet mutex; every quote path MUST acquire
--    it before reading usage. READ COMMITTED ensures the post-lock usage query
--    sees a quote committed by the transaction that previously held this lock.
-- 2. After acquiring the lock, capture clock_timestamp() (not now(), whose
--    value is fixed at transaction start and may predate a lock wait).
-- 3. Sum quotes.purchase_cost_usdg_atomic for that trader where issued_at is
--    strictly newer than captured_time - interval '24 hours' and <= captured_time,
--    counting ACCEPTED/SETTLED plus ISSUED quotes whose expires_at is still
--    in the future. CANCELLED, EXPIRED and stale ISSUED quotes do not count.
-- 4. Validate the configured USDG atomic-unit cap and requested amount are
--    positive NUMERIC(78,0) values. Insert the ISSUED quote with issued_at set
--    to the captured time only when used + requested <= configured cap.
-- 5. Keep the wallet lock, usage calculation, quote insert, and matching
--    treasury reservation in one transaction. Commit all or roll back all.
--    Never perform the usage check in a separate transaction or before locking.
-- 6. All code paths must lock the trader row first, then treasury_state, to
--    maintain one global lock order and avoid wallet/treasury deadlocks.
-- Expired ISSUED quotes stop consuming wallet allowance by predicate even if
-- a cleanup worker has not yet changed their status. Accepted/settled quotes
-- remain in the rolling window for the full 24 hours from issued_at.
--
-- No database functions, triggers, workers, public API grants, or RLS policies
-- are created here. No live trading or payout is enabled by this schema.
-- Backend access must be granted explicitly after the ABC auth model is selected.

-- Keep the isolated PostgreSQL fixture schema aligned with the production referral migration.
\ir ../supabase/migrations/20261225224704_abc_referral_rewards.sql


-- Latest protected maintenance-worker result is queryable for production SQL checks.
create table if not exists abc_private.worker_health (
  worker_name text primary key check (worker_name = 'treasury-maintenance'),
  status text not null check (status in ('RUNNING','SUCCEEDED','FAILED')),
  started_at timestamptz not null default clock_timestamp(),
  completed_at timestamptz,
  last_error text,
  result jsonb not null default '{}'::jsonb check (jsonb_typeof(result) = 'object'),
  updated_at timestamptz not null default clock_timestamp(),
  check (
    (status = 'RUNNING' and completed_at is null)
    or (status in ('SUCCEEDED','FAILED') and completed_at is not null)
  )
);
alter table abc_private.worker_health enable row level security;
revoke all on abc_private.worker_health from public;
do $
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on abc_private.worker_health from anon';
  end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    execute 'revoke all on abc_private.worker_health from authenticated';
  end if;
end $;
