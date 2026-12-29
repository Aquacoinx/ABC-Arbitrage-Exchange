CREATE TABLE IF NOT EXISTS abc_private.admin_cycle_action_audit (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  cycle_id uuid NOT NULL REFERENCES abc_private.participant_cycles(id),
  actor_auth_user_id uuid NOT NULL,
  actor_wallet_address text NOT NULL CHECK (actor_wallet_address ~ '^0x[0-9a-f]{40}$'),
  action text NOT NULL CHECK (action IN ('APPROVE_EARLY','EXTEND_WAIT','CANCEL_PAYOUT')),
  reason text NOT NULL CHECK (length(reason) BETWEEN 10 AND 500),
  previous_status text NOT NULL,
  new_status text NOT NULL,
  previous_hold_eligible_at timestamptz,
  new_hold_eligible_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE INDEX IF NOT EXISTS admin_cycle_action_audit_cycle_created_idx
  ON abc_private.admin_cycle_action_audit (cycle_id, created_at DESC);

ALTER TABLE abc_private.admin_cycle_action_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE abc_private.admin_cycle_action_audit FORCE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE abc_private.admin_cycle_action_audit FROM PUBLIC, anon, authenticated;
DROP POLICY IF EXISTS admin_cycle_action_audit_browser_deny ON abc_private.admin_cycle_action_audit;
CREATE POLICY admin_cycle_action_audit_browser_deny
  ON abc_private.admin_cycle_action_audit
  FOR ALL TO anon, authenticated
  USING (false)
  WITH CHECK (false);
