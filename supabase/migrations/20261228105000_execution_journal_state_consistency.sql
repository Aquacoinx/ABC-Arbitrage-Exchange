-- Make the submitted-state invariant reject NULL transaction hashes explicitly.
ALTER TABLE abc_private.execution_journal
  DROP CONSTRAINT execution_journal_check;
ALTER TABLE abc_private.execution_journal
  ADD CONSTRAINT execution_journal_state_consistency CHECK (
    (status = 'SUBMITTED'
      AND transaction_hash IS NOT NULL
      AND transaction_hash ~ '^0x[0-9a-fA-F]{64}$'
      AND submitted_at IS NOT NULL
      AND failure_reason IS NULL)
    OR (status = 'FAILED'
      AND transaction_hash IS NULL
      AND submitted_at IS NULL
      AND failure_reason IS NOT NULL)
    OR (status = 'RESERVED'
      AND transaction_hash IS NULL
      AND submitted_at IS NULL
      AND failure_reason IS NULL)
  );