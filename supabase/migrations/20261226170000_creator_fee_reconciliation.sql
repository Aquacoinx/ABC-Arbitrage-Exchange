-- Separate accrued Pons creator-fee events from USDG actually claimed into the treasury.
-- Only creator_fee_claim_receipts fund treasury_state; per-trade accruals remain non-cash.
CREATE TABLE abc_private.creator_fee_claim_receipts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  chain_id text NOT NULL DEFAULT '4663' CHECK (chain_id = '4663'),
  transaction_hash text NOT NULL CHECK (transaction_hash ~ '^0x[0-9a-f]{64}$'),
  log_index integer NOT NULL CHECK (log_index >= 0),
  recipient_wallet text NOT NULL CHECK (recipient_wallet = lower('0x7d2fdbd9d99287c866f97fa161469ce828f52dfa')),
  amount_usdg_atomic numeric(78,0) NOT NULL CHECK (amount_usdg_atomic > 0),
  block_number numeric(78,0) NOT NULL CHECK (block_number > 0),
  finalized boolean NOT NULL DEFAULT true CHECK (finalized),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (chain_id, transaction_hash, log_index)
);

CREATE TABLE abc_private.creator_fee_scan_state (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  last_scanned_block numeric(78,0) NOT NULL DEFAULT 0 CHECK (last_scanned_block >= 0),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
INSERT INTO abc_private.creator_fee_scan_state(singleton,last_scanned_block)
VALUES (true,0)
ON CONFLICT (singleton) DO NOTHING;

ALTER TABLE abc_private.creator_fee_claim_receipts ENABLE ROW LEVEL SECURITY;
ALTER TABLE abc_private.creator_fee_scan_state ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE abc_private.creator_fee_claim_receipts, abc_private.creator_fee_scan_state
  FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE abc_private.creator_fee_claim_receipts, abc_private.creator_fee_scan_state
  TO service_role;
