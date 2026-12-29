alter table abc_private.participant_cycles
  add constraint participant_cycles_purchase_limit
    check (purchase_cost_usdg_atomic <= 100000000),
  add constraint participant_cycles_payout_math
    check (total_payout_usdg_atomic is null or
           total_payout_usdg_atomic = purchase_cost_usdg_atomic + additional_return_usdg_atomic),
  add constraint participant_cycles_reserve_math
    check (reserved_usdg_atomic is null or
           reserved_usdg_atomic = total_payout_usdg_atomic + execution_cost_reserve_usdg_atomic),
  add constraint participant_cycles_wait_band_range
    check (
      estimated_settlement_wait_ms is null or
      (selected_wait_band = '1_6_HOURS' and estimated_settlement_wait_ms between 3600000 and 21600000) or
      (selected_wait_band = '6_12_HOURS' and estimated_settlement_wait_ms between 21600000 and 43200000) or
      (selected_wait_band = '12_18_HOURS' and estimated_settlement_wait_ms between 43200000 and 64800000) or
      (selected_wait_band = '18_24_HOURS' and estimated_settlement_wait_ms between 64800000 and 86400000)
    );
