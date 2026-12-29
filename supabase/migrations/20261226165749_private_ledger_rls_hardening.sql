-- Defense in depth for the private ABC ledger.
-- abc_private has no USAGE grant for anon/authenticated and the application uses
-- the trusted server-side PostgreSQL connection. Browser-facing roles receive
-- no table access; no permissive RLS policies are created.
ALTER TABLE abc_private.traders ENABLE ROW LEVEL SECURITY;
ALTER TABLE abc_private.queue_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE abc_private.treasury_state ENABLE ROW LEVEL SECURITY;
ALTER TABLE abc_private.creator_fee_receipts ENABLE ROW LEVEL SECURITY;
ALTER TABLE abc_private.quotes ENABLE ROW LEVEL SECURITY;
ALTER TABLE abc_private.quote_reservations ENABLE ROW LEVEL SECURITY;
ALTER TABLE abc_private.treasury_ledger ENABLE ROW LEVEL SECURITY;
ALTER TABLE abc_private.settlements ENABLE ROW LEVEL SECURITY;
ALTER TABLE abc_private.referral_rewards ENABLE ROW LEVEL SECURITY;
ALTER TABLE abc_private.referral_withdrawals ENABLE ROW LEVEL SECURITY;
ALTER TABLE abc_private.referral_ledger ENABLE ROW LEVEL SECURITY;
ALTER TABLE abc_private.settlement_intents ENABLE ROW LEVEL SECURITY;
ALTER TABLE abc_private.creator_fee_claim_receipts ENABLE ROW LEVEL SECURITY;
ALTER TABLE abc_private.creator_fee_scan_state ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON SCHEMA abc_private FROM PUBLIC, anon, authenticated;
REVOKE ALL ON ALL TABLES IN SCHEMA abc_private FROM PUBLIC, anon, authenticated;
