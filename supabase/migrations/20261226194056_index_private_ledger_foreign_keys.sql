-- Cover private-ledger foreign-key lookup paths identified by the live Supabase linter.
CREATE INDEX IF NOT EXISTS queue_entries_trader_id_idx
  ON abc_private.queue_entries (trader_id);
CREATE INDEX IF NOT EXISTS quote_reservations_quote_amount_idx
  ON abc_private.quote_reservations (quote_id, amount_usdg_atomic);
CREATE INDEX IF NOT EXISTS quotes_queue_entry_trader_idx
  ON abc_private.quotes (queue_entry_id, trader_id);
CREATE INDEX IF NOT EXISTS referral_ledger_reward_id_idx
  ON abc_private.referral_ledger (reward_id);
CREATE INDEX IF NOT EXISTS referral_ledger_withdrawal_id_idx
  ON abc_private.referral_ledger (withdrawal_id);
CREATE INDEX IF NOT EXISTS referral_rewards_referred_trader_id_idx
  ON abc_private.referral_rewards (referred_trader_id);
CREATE INDEX IF NOT EXISTS referral_withdrawals_referrer_trader_id_idx
  ON abc_private.referral_withdrawals (referrer_trader_id);
CREATE INDEX IF NOT EXISTS settlement_intents_trader_id_idx
  ON abc_private.settlement_intents (trader_id);
CREATE INDEX IF NOT EXISTS settlements_settlement_intent_id_idx
  ON abc_private.settlements (settlement_intent_id);
CREATE INDEX IF NOT EXISTS settlements_quote_trader_idx
  ON abc_private.settlements (quote_id, trader_id);
CREATE INDEX IF NOT EXISTS traders_referred_by_trader_id_idx
  ON abc_private.traders (referred_by_trader_id);
