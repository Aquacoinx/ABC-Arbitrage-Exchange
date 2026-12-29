alter table abc_private.participant_cycles
  add column actual_payout_execution_cost_usdg_atomic numeric(78,0),
  add constraint participant_cycles_actual_payout_execution_cost_check
    check (actual_payout_execution_cost_usdg_atomic is null or actual_payout_execution_cost_usdg_atomic >= 0);

alter table abc_private.referral_rewards
  alter column settlement_id drop not null,
  alter column quote_id drop not null,
  add column participant_cycle_id uuid references abc_private.participant_cycles(id) on delete restrict;

create unique index referral_rewards_participant_cycle_id_key
  on abc_private.referral_rewards(participant_cycle_id);

alter table abc_private.referral_rewards
  add constraint referral_rewards_source_check
    check (
      (participant_cycle_id is not null and settlement_id is null and quote_id is null)
      or
      (participant_cycle_id is null and settlement_id is not null and quote_id is not null)
    );
