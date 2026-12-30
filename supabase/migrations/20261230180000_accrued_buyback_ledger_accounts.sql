ALTER TABLE abc_private.treasury_ledger
  DROP CONSTRAINT IF EXISTS treasury_ledger_account_check;

ALTER TABLE abc_private.treasury_ledger
  ADD CONSTRAINT treasury_ledger_account_check
  CHECK (account IN (
    'CREATOR_FEES_RECEIVED',
    'BUYBACK_AVAILABLE',
    'BUYBACK_COMMITTED',
    'BUYBACK_SPENT',
    'OPERATIONS_RETAINED',
    'BUYBACK_ACCRUED_COMMITTED',
    'BUYBACK_ACCRUED_SPENT'
  ));
