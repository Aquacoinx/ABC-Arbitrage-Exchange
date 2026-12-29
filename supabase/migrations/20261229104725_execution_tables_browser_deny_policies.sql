-- Keep the execution and participant-cycle evidence tables explicitly deny-only
-- for browser-facing roles. The server uses its trusted PostgreSQL connection.
CREATE POLICY abc_private_deny_browser_access ON abc_private.execution_journal
  FOR ALL TO anon, authenticated USING (false) WITH CHECK (false);

CREATE POLICY abc_private_deny_browser_access ON abc_private.execution_receipt_reconciliations
  FOR ALL TO anon, authenticated USING (false) WITH CHECK (false);

CREATE POLICY abc_private_deny_browser_access ON abc_private.participant_cycles
  FOR ALL TO anon, authenticated USING (false) WITH CHECK (false);
