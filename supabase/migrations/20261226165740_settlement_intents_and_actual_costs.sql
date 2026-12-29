-- Persist the participant buy/transfer leg before the manual treasury payout.
-- Final settlement rows remain finalized-only; accepted quotes keep their reserve
-- committed until a read-only verifier confirms the central-wallet USDG payout.
ALTER TABLE abc_private.settlements
  ADD COLUMN settlement_intent_id uuid,
  ADD COLUMN participant_buy_tx_hash text,
  ADD COLUMN participant_buy_swap_log_index integer,
  ADD COLUMN participant_buy_abc_log_index integer,
  ADD COLUMN participant_buy_usdg_log_indices integer[] NOT NULL DEFAULT '{}',
  ADD COLUMN participant_transfer_tx_hash text,
  ADD COLUMN participant_transfer_log_index integer,
  ADD COLUMN actual_purchase_cost_usdg_atomic numeric(78,0),
  ADD COLUMN actual_execution_costs_usdg_atomic numeric(78,0),
  ADD COLUMN realized_return_usdg_atomic numeric(78,0),
  ADD COLUMN realized_return_bps integer,
  ADD COLUMN participant_buy_block_number bigint,
  ADD COLUMN participant_transfer_block_number bigint,
  ADD COLUMN payout_block_number bigint;

CREATE TABLE abc_private.settlement_intents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  quote_id uuid NOT NULL UNIQUE REFERENCES abc_private.quotes(id),
  trader_id uuid NOT NULL REFERENCES abc_private.traders(id),
  participant_wallet text NOT NULL CHECK (participant_wallet ~ '^0x[0-9a-f]{40}$'),
  participant_buy_tx_hash text NOT NULL CHECK (participant_buy_tx_hash ~ '^0x[0-9a-f]{64}$'),
  participant_buy_swap_log_index integer NOT NULL CHECK (participant_buy_swap_log_index >= 0),
  participant_buy_abc_log_index integer NOT NULL CHECK (participant_buy_abc_log_index >= 0),
  participant_buy_usdg_log_indices integer[] NOT NULL DEFAULT '{}',
  participant_transfer_tx_hash text NOT NULL CHECK (participant_transfer_tx_hash ~ '^0x[0-9a-f]{64}$'),
  participant_transfer_log_index integer NOT NULL CHECK (participant_transfer_log_index >= 0),
  actual_purchase_cost_usdg_atomic numeric(78,0) NOT NULL CHECK (actual_purchase_cost_usdg_atomic > 0),
  actual_abc_acquired_atomic numeric(78,0) NOT NULL CHECK (actual_abc_acquired_atomic > 0),
  actual_abc_transferred_atomic numeric(78,0) NOT NULL CHECK (actual_abc_transferred_atomic > 0),
  participant_buy_gas_cost_wei numeric(78,0) NOT NULL CHECK (participant_buy_gas_cost_wei >= 0),
  participant_transfer_gas_cost_wei numeric(78,0) NOT NULL CHECK (participant_transfer_gas_cost_wei >= 0),
  participant_buy_execution_cost_usdg_atomic numeric(78,0) NOT NULL CHECK (participant_buy_execution_cost_usdg_atomic >= 0),
  participant_transfer_execution_cost_usdg_atomic numeric(78,0) NOT NULL CHECK (participant_transfer_execution_cost_usdg_atomic >= 0),
  participant_buy_block_number bigint NOT NULL CHECK (participant_buy_block_number > 0),
  participant_transfer_block_number bigint NOT NULL CHECK (participant_transfer_block_number >= participant_buy_block_number),
  participant_buy_block_timestamp timestamptz NOT NULL,
  participant_transfer_block_timestamp timestamptz NOT NULL,
  status text NOT NULL DEFAULT 'AWAITING_TREASURY_PAYOUT'
    CHECK (status IN ('AWAITING_TREASURY_PAYOUT','SETTLED','CANCELLED')),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (participant_buy_tx_hash, participant_buy_swap_log_index),
  UNIQUE (participant_transfer_tx_hash, participant_transfer_log_index)
);

ALTER TABLE abc_private.settlements
  ADD CONSTRAINT settlements_intent_fk
    FOREIGN KEY (settlement_intent_id) REFERENCES abc_private.settlement_intents(id),
  ADD CONSTRAINT settlements_actual_purchase_positive
    CHECK (actual_purchase_cost_usdg_atomic IS NULL OR actual_purchase_cost_usdg_atomic > 0),
  ADD CONSTRAINT settlements_actual_execution_nonnegative
    CHECK (actual_execution_costs_usdg_atomic IS NULL OR actual_execution_costs_usdg_atomic >= 0);

CREATE UNIQUE INDEX settlement_intents_buy_abc_log_unique
  ON abc_private.settlement_intents(participant_buy_tx_hash, participant_buy_abc_log_index);
CREATE UNIQUE INDEX settlements_intent_unique
  ON abc_private.settlements(settlement_intent_id)
  WHERE settlement_intent_id IS NOT NULL;
CREATE UNIQUE INDEX settlements_participant_buy_swap_unique
  ON abc_private.settlements(participant_buy_tx_hash, participant_buy_swap_log_index);
CREATE UNIQUE INDEX settlements_participant_transfer_unique
  ON abc_private.settlements(participant_transfer_tx_hash, participant_transfer_log_index);

ALTER TABLE abc_private.settlement_intents ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE abc_private.settlement_intents FROM PUBLIC, anon, authenticated;
GRANT USAGE ON SCHEMA abc_private TO service_role;
GRANT ALL ON TABLE abc_private.settlement_intents TO service_role;
