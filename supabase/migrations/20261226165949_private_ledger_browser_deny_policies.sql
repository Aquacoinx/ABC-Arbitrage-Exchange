-- Explicitly deny browser-facing roles on every private ABC ledger table.
-- The trusted service_role bypasses RLS and keeps only its explicitly granted tables.
CREATE POLICY abc_private_deny_browser_access ON abc_private.traders
  FOR ALL TO anon, authenticated USING (false) WITH CHECK (false);

CREATE POLICY abc_private_deny_browser_access ON abc_private.queue_entries
  FOR ALL TO anon, authenticated USING (false) WITH CHECK (false);

CREATE POLICY abc_private_deny_browser_access ON abc_private.treasury_state
  FOR ALL TO anon, authenticated USING (false) WITH CHECK (false);

CREATE POLICY abc_private_deny_browser_access ON abc_private.creator_fee_receipts
  FOR ALL TO anon, authenticated USING (false) WITH CHECK (false);

CREATE POLICY abc_private_deny_browser_access ON abc_private.quotes
  FOR ALL TO anon, authenticated USING (false) WITH CHECK (false);

CREATE POLICY abc_private_deny_browser_access ON abc_private.quote_reservations
  FOR ALL TO anon, authenticated USING (false) WITH CHECK (false);

CREATE POLICY abc_private_deny_browser_access ON abc_private.treasury_ledger
  FOR ALL TO anon, authenticated USING (false) WITH CHECK (false);

CREATE POLICY abc_private_deny_browser_access ON abc_private.settlements
  FOR ALL TO anon, authenticated USING (false) WITH CHECK (false);

CREATE POLICY abc_private_deny_browser_access ON abc_private.referral_rewards
  FOR ALL TO anon, authenticated USING (false) WITH CHECK (false);

CREATE POLICY abc_private_deny_browser_access ON abc_private.referral_withdrawals
  FOR ALL TO anon, authenticated USING (false) WITH CHECK (false);

CREATE POLICY abc_private_deny_browser_access ON abc_private.referral_ledger
  FOR ALL TO anon, authenticated USING (false) WITH CHECK (false);

CREATE POLICY abc_private_deny_browser_access ON abc_private.settlement_intents
  FOR ALL TO anon, authenticated USING (false) WITH CHECK (false);

CREATE POLICY abc_private_deny_browser_access ON abc_private.creator_fee_claim_receipts
  FOR ALL TO anon, authenticated USING (false) WITH CHECK (false);

CREATE POLICY abc_private_deny_browser_access ON abc_private.creator_fee_scan_state
  FOR ALL TO anon, authenticated USING (false) WITH CHECK (false);
