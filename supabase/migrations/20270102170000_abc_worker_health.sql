create table if not exists abc_private.worker_health (
  worker_name text primary key
    check (worker_name = 'treasury-maintenance'),
  status text not null
    check (status in ('RUNNING','SUCCEEDED','FAILED')),
  started_at timestamptz not null default clock_timestamp(),
  completed_at timestamptz,
  last_error text,
  result jsonb not null default '{}'::jsonb
    check (jsonb_typeof(result) = 'object'),
  updated_at timestamptz not null default clock_timestamp(),
  check (
    (status = 'RUNNING' and completed_at is null)
    or (status in ('SUCCEEDED','FAILED') and completed_at is not null)
  )
);
comment on table abc_private.worker_health is
  'Latest execution heartbeat and compact result for protected ABC maintenance workers.';
alter table abc_private.worker_health enable row level security;
revoke all on abc_private.worker_health from public, anon, authenticated;