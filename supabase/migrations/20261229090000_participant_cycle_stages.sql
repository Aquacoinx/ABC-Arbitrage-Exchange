-- Participant-cycle lifecycle for the market-buy -> one-hour hold -> project-return flow.
-- This migration adds persistent evidence/state only. It does not enable quotes,
-- wallet signing, swaps, transfers, payouts, or any on-chain escrow deployment.

CREATE TABLE abc_private.participant_cycles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  trader_id uuid NOT NULL REFERENCES abc_private.traders(id),
  participant_wallet text NOT NULL CHECK (participant_wallet ~ '^0x[0-9a-f]{40}$'),
  purchase_tx_hash text NOT NULL CHECK (purchase_tx_hash ~ '^0x[0-9a-f]{64}$'),
  purchase_swap_log_index integer NOT NULL CHECK (purchase_swap_log_index >= 0),
  purchase_abc_log_index integer NOT NULL CHECK (purchase_abc_log_index >= 0),
  purchase_usdg_log_indices integer[] NOT NULL DEFAULT '{}',
  purchase_cost_usdg_atomic numeric(78,0) NOT NULL CHECK (purchase_cost_usdg_atomic > 0),
  abc_acquired_atomic numeric(78,0) NOT NULL CHECK (abc_acquired_atomic > 0),
  purchase_block_number bigint NOT NULL CHECK (purchase_block_number > 0),
  purchase_block_timestamp timestamptz NOT NULL,
  purchase_verified_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  hold_eligible_at timestamptz NOT NULL,
  status text NOT NULL DEFAULT 'HOLDING'
    CHECK (status IN (
      'HOLDING', 'READY_FOR_RETURN', 'RETURNED_TO_PROJECT',
      'IN_SETTLEMENT_QUEUE', 'SETTLED', 'CANCELLED', 'REJECTED'
    )),
  return_tx_hash text CHECK (return_tx_hash IS NULL OR return_tx_hash ~ '^0x[0-9a-f]{64}$'),
  return_log_index integer CHECK (return_log_index IS NULL OR return_log_index >= 0),
  abc_returned_atomic numeric(78,0) CHECK (abc_returned_atomic IS NULL OR abc_returned_atomic > 0),
  return_block_number bigint CHECK (return_block_number IS NULL OR return_block_number > 0),
  return_block_timestamp timestamptz,
  payout_not_before timestamptz,
  cancellation_requested_at timestamptz,
  cancellation_payout_tx_hash text CHECK (
    cancellation_payout_tx_hash IS NULL OR cancellation_payout_tx_hash ~ '^0x[0-9a-f]{64}$'
  ),
  settled_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (purchase_tx_hash, purchase_swap_log_index),
  CHECK (hold_eligible_at >= purchase_block_timestamp + interval '1 hour'),
  CHECK (
    (return_tx_hash IS NULL AND return_log_index IS NULL AND abc_returned_atomic IS NULL
      AND return_block_number IS NULL AND return_block_timestamp IS NULL AND payout_not_before IS NULL)
    OR
    (return_tx_hash IS NOT NULL AND return_log_index IS NOT NULL AND abc_returned_atomic IS NOT NULL
      AND return_block_number IS NOT NULL AND return_block_timestamp IS NOT NULL AND payout_not_before IS NOT NULL)
  )
);

CREATE INDEX participant_cycles_wallet_history
  ON abc_private.participant_cycles(trader_id, created_at DESC);

CREATE INDEX participant_cycles_hold_eligibility
  ON abc_private.participant_cycles(hold_eligible_at, created_at)
  WHERE status = 'HOLDING';

ALTER TABLE abc_private.queue_entries
  ADD COLUMN cycle_id uuid REFERENCES abc_private.participant_cycles(id);

CREATE UNIQUE INDEX queue_entries_cycle_unique
  ON abc_private.queue_entries(cycle_id)
  WHERE cycle_id IS NOT NULL;

ALTER TABLE abc_private.settlement_intents
  ADD COLUMN cycle_id uuid REFERENCES abc_private.participant_cycles(id),
  ADD COLUMN payout_not_before timestamptz,
  ADD COLUMN payout_kind text NOT NULL DEFAULT 'COMPLETION'
    CHECK (payout_kind IN ('COMPLETION', 'CANCELLATION'));

CREATE UNIQUE INDEX settlement_intents_cycle_unique
  ON abc_private.settlement_intents(cycle_id)
  WHERE cycle_id IS NOT NULL;

-- A participant may have several independent cycles active at once.
-- The trader row remains the serialization lock for wallet-level exposure
-- and Treasury reservation checks in the quote issuer.
DROP INDEX IF EXISTS abc_private.queue_one_active_entry_per_trader;

ALTER TABLE abc_private.participant_cycles ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE abc_private.participant_cycles FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE abc_private.participant_cycles TO service_role;
