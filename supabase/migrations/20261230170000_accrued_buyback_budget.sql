ALTER TABLE abc_private.treasury_state
  ADD COLUMN IF NOT EXISTS buyback_accrued_committed_usdg numeric(78,0) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS buyback_accrued_spent_usdg numeric(78,0) NOT NULL DEFAULT 0;

ALTER TABLE abc_private.treasury_state
  ADD CONSTRAINT treasury_state_buyback_accrued_committed_nonnegative
    CHECK (buyback_accrued_committed_usdg >= 0),
  ADD CONSTRAINT treasury_state_buyback_accrued_spent_nonnegative
    CHECK (buyback_accrued_spent_usdg >= 0);

COMMENT ON COLUMN abc_private.treasury_state.buyback_accrued_committed_usdg IS
  'Finalized creator-fee 80 percent buyback budget committed to active participant cycles; independent of claimed cash.';
COMMENT ON COLUMN abc_private.treasury_state.buyback_accrued_spent_usdg IS
  'Finalized creator-fee 80 percent buyback budget consumed by completed participant payouts; independent of claimed cash.';
