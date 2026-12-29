alter table abc_private.participant_cycles
  add column cancel_requested_at timestamptz;

alter table abc_private.participant_cycles
  drop constraint participant_cycles_status_check,
  drop constraint participant_cycles_check1,
  drop constraint participant_cycles_check2,
  drop constraint participant_cycles_check3;

alter table abc_private.participant_cycles
  add constraint participant_cycles_status_check
    check (status in ('PURCHASE_VERIFIED','HOLD_ELIGIBLE','RETURN_QUOTED','PAYOUT_QUEUED','CANCEL_PENDING','SETTLED','CANCELLED','REJECTED')),
  add constraint participant_cycles_quote_terms_check
    check (
      status not in ('RETURN_QUOTED','PAYOUT_QUEUED','CANCEL_PENDING','SETTLED','CANCELLED')
      or (selected_wait_band is not null and return_bps is not null
          and additional_return_usdg_atomic is not null and total_payout_usdg_atomic is not null
          and reserved_usdg_atomic is not null)
    ),
  add constraint participant_cycles_return_evidence_check
    check (
      status not in ('PAYOUT_QUEUED','CANCEL_PENDING','SETTLED','CANCELLED')
      or (return_tx_hash is not null and return_block_number is not null
          and return_block_timestamp is not null and payout_queue_entered_at is not null)
    ),
  add constraint participant_cycles_final_payout_check
    check (
      status not in ('SETTLED','CANCELLED')
      or (payout_tx_hash is not null and actual_payout_usdg_atomic is not null and settled_at is not null)
    ),
  add constraint participant_cycles_cancel_principal_only_check
    check (
      status <> 'CANCEL_PENDING'
      or (additional_return_usdg_atomic = 0
          and total_payout_usdg_atomic = purchase_cost_usdg_atomic
          and cancel_requested_at is not null)
    );
