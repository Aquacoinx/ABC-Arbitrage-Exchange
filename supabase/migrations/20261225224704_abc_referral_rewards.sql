-- ABC referral rewards: accrued only from finalized profitable quote-linked settlements.
-- USDG uses 6 decimals; 10 USDG minimum = 10,000,000 atomic units.
-- This migration adds accounting only. It does not transfer funds or enable payouts.

alter table abc_private.traders
  add column if not exists referred_by_trader_id uuid
    references abc_private.traders(id) on delete restrict;

alter table abc_private.traders
  add column if not exists referral_code text;

create unique index if not exists traders_referral_code_unique
  on abc_private.traders(referral_code)
  where referral_code is not null;

alter table abc_private.traders
  add constraint traders_no_self_referral
  check (referred_by_trader_id is null or referred_by_trader_id <> id);

create table if not exists abc_private.referral_rewards (
  id uuid primary key default gen_random_uuid(),
  settlement_id uuid not null unique references abc_private.settlements(id) on delete restrict,
  quote_id uuid not null unique references abc_private.quotes(id) on delete restrict,
  referrer_trader_id uuid not null references abc_private.traders(id) on delete restrict,
  referred_trader_id uuid not null references abc_private.traders(id) on delete restrict,
  realized_additional_return_usdg_atomic numeric(78,0) not null check (realized_additional_return_usdg_atomic > 0),
  reward_usdg_atomic numeric(78,0) not null check (reward_usdg_atomic > 0),
  reward_bps integer not null default 1000 check (reward_bps = 1000),
  created_at timestamptz not null default now(),
  check (referrer_trader_id <> referred_trader_id)
);

create index if not exists referral_rewards_referrer_created
  on abc_private.referral_rewards(referrer_trader_id, created_at);

create table if not exists abc_private.referral_withdrawals (
  id uuid primary key default gen_random_uuid(),
  referrer_trader_id uuid not null references abc_private.traders(id) on delete restrict,
  amount_usdg_atomic numeric(78,0) not null check (amount_usdg_atomic >= 10000000),
  status text not null default 'PENDING_FUNDS'
    check (status in ('PENDING_FUNDS', 'RESERVED_FOR_MANUAL_PAYOUT', 'PAID', 'CANCELLED')),
  idempotency_key text not null unique,
  payout_transaction_hash text unique,
  requested_at timestamptz not null default now(),
  reserved_at timestamptz,
  paid_at timestamptz,
  check (
    (status <> 'PAID' or (payout_transaction_hash is not null and paid_at is not null))
    and (status <> 'RESERVED_FOR_MANUAL_PAYOUT' or reserved_at is not null)
  )
);

create index if not exists referral_withdrawals_pending
  on abc_private.referral_withdrawals(requested_at)
  where status = 'PENDING_FUNDS';

create table if not exists abc_private.referral_ledger (
  id uuid primary key default gen_random_uuid(),
  referrer_trader_id uuid not null references abc_private.traders(id) on delete restrict,
  event_type text not null check (event_type in ('REWARD_ACCRUAL', 'WITHDRAWAL_RESERVATION', 'PAYOUT_CONFIRMED', 'WITHDRAWAL_CANCELLED')),
  delta_usdg_atomic numeric(78,0) not null check (delta_usdg_atomic <> 0),
  reward_id uuid references abc_private.referral_rewards(id) on delete restrict,
  withdrawal_id uuid references abc_private.referral_withdrawals(id) on delete restrict,
  idempotency_key text not null unique,
  created_at timestamptz not null default now(),
  check (
    (event_type = 'REWARD_ACCRUAL' and reward_id is not null and withdrawal_id is null and delta_usdg_atomic > 0)
    or (event_type <> 'REWARD_ACCRUAL' and withdrawal_id is not null and reward_id is null)
  )
);

create index if not exists referral_ledger_referrer_created
  on abc_private.referral_ledger(referrer_trader_id, created_at);

-- Referral data is server-only. Explicitly remove client-role grants and add RLS
-- as defense in depth; the application uses its private PostgreSQL connection.
alter table abc_private.referral_rewards enable row level security;
alter table abc_private.referral_withdrawals enable row level security;
alter table abc_private.referral_ledger enable row level security;
revoke all on table abc_private.referral_rewards,
  abc_private.referral_withdrawals, abc_private.referral_ledger from public;

do $abc$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on table abc_private.referral_rewards, abc_private.referral_withdrawals, abc_private.referral_ledger from anon';
  end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    execute 'revoke all on table abc_private.referral_rewards, abc_private.referral_withdrawals, abc_private.referral_ledger from authenticated';
  end if;
end
$abc$;
