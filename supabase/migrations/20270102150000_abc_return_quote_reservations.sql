alter table abc_private.participant_abc_cycle_state
 add column if not exists selected_wait_ms integer,
 add column if not exists return_target_usdg_atomic numeric(78,0),
 add column if not exists return_bps integer,
 add column if not exists return_quote_evidence jsonb;
do $$ begin alter table abc_private.participant_abc_cycle_state add constraint participant_abc_return_target_positive
 check(return_target_usdg_atomic is null or return_target_usdg_atomic>0); exception when duplicate_object then null; end $$;
do $$ begin alter table abc_private.participant_abc_cycle_state add constraint participant_abc_return_bps_approved
 check(return_bps is null or return_bps between 200 and 500); exception when duplicate_object then null; end $$;
do $$ begin alter table abc_private.participant_abc_cycle_state add constraint participant_abc_return_quote_evidence_object
 check(return_quote_evidence is null or jsonb_typeof(return_quote_evidence)='object'); exception when duplicate_object then null; end $$;
comment on column abc_private.participant_abc_cycle_state.return_quote_evidence is
 'Server-generated pinned Pons v4 evidence used to size the exact reserved ABC return.';

do $$ begin alter table abc_private.participant_abc_cycle_state add constraint participant_abc_selected_wait_range
 check(selected_wait_ms is null or selected_wait_ms between 3600000 and 86400000); exception when duplicate_object then null; end $$;