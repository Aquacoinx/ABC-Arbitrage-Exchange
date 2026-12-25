-- Align ABC production fee receipts and treasury balances with the approved 3% fee split.
-- Project receives 270 bps; Pons receives 30 bps; 80% of project receipts
-- is allocated to buyback and 20% retained for project operations.
BEGIN;

ALTER TABLE abc_private.creator_fee_receipts
  DROP CONSTRAINT IF EXISTS creator_fee_receipts_fee_bps_check;
ALTER TABLE abc_private.creator_fee_receipts
  ALTER COLUMN fee_bps SET DEFAULT 270;
ALTER TABLE abc_private.creator_fee_receipts
  ADD CONSTRAINT creator_fee_receipts_fee_bps_check CHECK (fee_bps = 270);

ALTER TABLE abc_private.creator_fee_receipts
  ADD COLUMN IF NOT EXISTS total_fee_bps integer NOT NULL DEFAULT 300
    CHECK (total_fee_bps = 300),
  ADD COLUMN IF NOT EXISTS pons_protocol_fee_bps integer NOT NULL DEFAULT 30
    CHECK (pons_protocol_fee_bps = 30);

ALTER TABLE abc_private.treasury_state
  ADD COLUMN IF NOT EXISTS operations_retained_usdg numeric(78,0) NOT NULL DEFAULT 0
    CHECK (operations_retained_usdg >= 0);

ALTER TABLE abc_private.treasury_ledger
  DROP CONSTRAINT IF EXISTS treasury_ledger_account_check;
ALTER TABLE abc_private.treasury_ledger
  ADD CONSTRAINT treasury_ledger_account_check
  CHECK (account IN (
    'CREATOR_FEES_RECEIVED',
    'BUYBACK_AVAILABLE',
    'BUYBACK_COMMITTED',
    'BUYBACK_SPENT',
    'OPERATIONS_RETAINED'
  ));

COMMIT;
