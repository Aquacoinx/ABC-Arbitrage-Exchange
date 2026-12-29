alter table abc_private.participant_cycles
  drop constraint participant_cycles_quote_terms_check,
  add constraint participant_cycles_active_quote_reserve_check
    check (
      status not in ('RETURN_QUOTED','PAYOUT_QUEUED','CANCEL_PENDING')
      or (selected_wait_band is not null and return_bps is not null
          and additional_return_usdg_atomic is not null and total_payout_usdg_atomic is not null
          and reserved_usdg_atomic is not null)
    ),
  add constraint participant_cycles_terminal_quote_terms_check
    check (
      status not in ('SETTLED','CANCELLED')
      or (selected_wait_band is not null and return_bps is not null
          and additional_return_usdg_atomic is not null and total_payout_usdg_atomic is not null)
    );
