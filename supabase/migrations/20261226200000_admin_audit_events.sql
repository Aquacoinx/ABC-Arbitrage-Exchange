-- Append-only audit trail for privileged treasury reconciliation operations.
CREATE TABLE abc_private.admin_audit_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  action text NOT NULL CHECK (action IN ('CREATOR_FEE_SCAN','CREATOR_FEE_STATUS','CREATOR_FEE_CLAIM_RECORD')),
  actor_type text NOT NULL CHECK (actor_type IN ('CENTRAL_WALLET','CRON','PARTICIPANT','UNKNOWN')),
  actor_wallet text CHECK (actor_wallet IS NULL OR actor_wallet ~ '^0x[0-9a-f]{40}$'),
  outcome text NOT NULL CHECK (outcome IN ('REQUESTED','SUCCEEDED','FAILED','DENIED')),
  request_id text CHECK (request_id IS NULL OR length(request_id) BETWEEN 1 AND 128),
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb
    CHECK (jsonb_typeof(metadata) = 'object' AND octet_length(metadata::text) <= 4096)
);

CREATE INDEX admin_audit_events_occurred_at_idx
  ON abc_private.admin_audit_events (occurred_at DESC);
CREATE INDEX admin_audit_events_action_idx
  ON abc_private.admin_audit_events (action, occurred_at DESC);

ALTER TABLE abc_private.admin_audit_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE abc_private.admin_audit_events FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE abc_private.admin_audit_events FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT ON TABLE abc_private.admin_audit_events TO service_role;

CREATE POLICY abc_private_deny_browser_access ON abc_private.admin_audit_events
  FOR ALL TO anon, authenticated USING (false) WITH CHECK (false);

CREATE OR REPLACE FUNCTION abc_private.reject_admin_audit_mutation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  RAISE EXCEPTION 'ABC_ADMIN_AUDIT_EVENTS_APPEND_ONLY';
END;
$$;
REVOKE ALL ON FUNCTION abc_private.reject_admin_audit_mutation() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION abc_private.reject_admin_audit_mutation() TO service_role;

CREATE TRIGGER admin_audit_events_no_update_delete
  BEFORE UPDATE OR DELETE ON abc_private.admin_audit_events
  FOR EACH ROW EXECUTE FUNCTION abc_private.reject_admin_audit_mutation();

CREATE TRIGGER admin_audit_events_no_truncate
  BEFORE TRUNCATE ON abc_private.admin_audit_events
  FOR EACH STATEMENT EXECUTE FUNCTION abc_private.reject_admin_audit_mutation();
