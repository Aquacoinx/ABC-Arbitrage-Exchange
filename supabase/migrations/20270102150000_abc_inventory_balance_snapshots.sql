-- Track physical Treasury ABC balances separately from participant-custody liabilities.
alter table abc_private.treasury_abc_inventory_ledger
  add column if not exists wallet_address text;

update abc_private.treasury_abc_inventory_ledger
   set wallet_address = case source_type
     when 'MARKET_BUYBACK' then '0x5ca7c5b4c8a6bb1b9944578cf754ade16dedf5d5'
     when 'PARTICIPANT_DEPOSIT' then '0x7d2fdbd9d99287c866f97fa161469ce828f52dfa'
     when 'PARTICIPANT_RETURN' then '0x5ca7c5b4c8a6bb1b9944578cf754ade16dedf5d5'
     when 'CANCELLATION_REFUND' then '0x7d2fdbd9d99287c866f97fa161469ce828f52dfa'
   end
 where wallet_address is null;

alter table abc_private.treasury_abc_inventory_ledger
  alter column wallet_address set not null;
alter table abc_private.treasury_abc_inventory_ledger
  add constraint treasury_abc_inventory_wallet_address_check
  check (wallet_address=lower(wallet_address) and wallet_address ~ '^0x[0-9a-f]{40}$');

alter table abc_private.participant_abc_inventory_reservations
  add column if not exists wallet_address text;
update abc_private.participant_abc_inventory_reservations
   set wallet_address='0x7d2fdbd9d99287c866f97fa161469ce828f52dfa'
 where wallet_address is null;
alter table abc_private.participant_abc_inventory_reservations
  alter column wallet_address set not null;
alter table abc_private.participant_abc_inventory_reservations
  add constraint participant_abc_inventory_reservation_wallet_check
  check (wallet_address=lower(wallet_address) and wallet_address ~ '^0x[0-9a-f]{40}$');

alter table abc_private.participant_abc_cycle_state
  add column if not exists return_source_wallet_address text
  check (return_source_wallet_address is null or
    (return_source_wallet_address=lower(return_source_wallet_address) and return_source_wallet_address ~ '^0x[0-9a-f]{40}$'));

create table if not exists abc_private.treasury_abc_inventory_snapshots (
  id bigserial primary key,
  chain_id integer not null check (chain_id=4663),
  token_address text not null check (token_address='0x31f557aaa9d3190501f7e55b8c6638e02dbd7fa2'),
  wallet_address text not null check (wallet_address=lower(wallet_address) and wallet_address in (
    '0x7d2fdbd9d99287c866f97fa161469ce828f52dfa',
    '0x5ca7c5b4c8a6bb1b9944578cf754ade16dedf5d5'
  )),
  balance_abc_atomic numeric(78,0) not null check (balance_abc_atomic >= 0),
  block_number bigint not null check (block_number > 0),
  block_hash text not null check (block_hash ~ '^0x[0-9a-f]{64}$'),
  block_timestamp timestamptz not null,
  evidence jsonb not null,
  recorded_at timestamptz not null default clock_timestamp(),
  unique(wallet_address,block_number)
);
create index if not exists treasury_abc_inventory_snapshot_latest
  on abc_private.treasury_abc_inventory_snapshots(wallet_address,block_number desc);

create or replace function abc_private.reject_abc_inventory_mutation()
returns trigger language plpgsql set search_path=pg_catalog,abc_private as $$
begin
  raise exception 'ABC_INVENTORY_LEDGER_APPEND_ONLY';
end;
$$;
drop trigger if exists treasury_abc_inventory_ledger_append_only on abc_private.treasury_abc_inventory_ledger;
create trigger treasury_abc_inventory_ledger_append_only
  before update or delete on abc_private.treasury_abc_inventory_ledger
  for each row execute function abc_private.reject_abc_inventory_mutation();
drop trigger if exists treasury_abc_inventory_snapshot_append_only on abc_private.treasury_abc_inventory_snapshots;
create trigger treasury_abc_inventory_snapshot_append_only
  before update or delete on abc_private.treasury_abc_inventory_snapshots
  for each row execute function abc_private.reject_abc_inventory_mutation();

alter table abc_private.treasury_abc_inventory_snapshots enable row level security;
revoke all on abc_private.treasury_abc_inventory_snapshots from public,anon,authenticated;
comment on table abc_private.treasury_abc_inventory_snapshots is
  'Finalized Robinhood Chain balanceOf snapshots for Treasury ABC wallets. Participant-custody ledger liabilities are subtracted before inventory is reserved.';
