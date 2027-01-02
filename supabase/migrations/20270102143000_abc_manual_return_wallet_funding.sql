-- Idempotent ledger support for manually purchased ABC sent to the dedicated return wallet.
alter table abc_private.treasury_abc_inventory_ledger
  drop constraint if exists treasury_abc_inventory_ledger_source_type_check;
alter table abc_private.treasury_abc_inventory_ledger
  add constraint treasury_abc_inventory_ledger_source_type_check
  check (source_type in ('MARKET_BUYBACK','MANUAL_RETURN_WALLET_FUNDING','PARTICIPANT_DEPOSIT','PARTICIPANT_RETURN','CANCELLATION_REFUND'));
alter table abc_private.treasury_abc_inventory_ledger
  drop constraint if exists treasury_abc_inventory_ledger_check;
alter table abc_private.treasury_abc_inventory_ledger
  add constraint treasury_abc_inventory_ledger_check check (
    (source_type='MARKET_BUYBACK' and inventory_bucket='TREASURY' and direction='CREDIT' and cycle_id is null and buyback_cycle_id is not null)
    or (source_type='MANUAL_RETURN_WALLET_FUNDING' and inventory_bucket='TREASURY' and direction='CREDIT' and cycle_id is null and buyback_cycle_id is null)
    or (source_type='PARTICIPANT_DEPOSIT' and inventory_bucket='PARTICIPANT_CUSTODY' and direction='CREDIT' and cycle_id is not null and buyback_cycle_id is null)
    or (source_type='PARTICIPANT_RETURN' and inventory_bucket='TREASURY' and direction='DEBIT' and cycle_id is not null and buyback_cycle_id is null)
    or (source_type='CANCELLATION_REFUND' and inventory_bucket='PARTICIPANT_CUSTODY' and direction='DEBIT' and cycle_id is not null and buyback_cycle_id is null)
  );
create table if not exists abc_private.treasury_abc_funding_scan_cursor (
  singleton_id boolean primary key default true check (singleton_id),
  last_scanned_block bigint not null check (last_scanned_block >= 0),
  updated_at timestamptz not null default clock_timestamp()
);
alter table abc_private.treasury_abc_funding_scan_cursor enable row level security;
revoke all on abc_private.treasury_abc_funding_scan_cursor from public,anon,authenticated;
