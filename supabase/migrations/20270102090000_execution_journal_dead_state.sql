-- Mark an ambiguous broadcast DEAD only after finalized-chain evidence proves it cannot execute.
ALTER TABLE abc_private.execution_journal
  DROP CONSTRAINT execution_journal_status_check;
ALTER TABLE abc_private.execution_journal
  DROP CONSTRAINT execution_journal_state_consistency;
ALTER TABLE abc_private.execution_journal
  ADD CONSTRAINT execution_journal_status_check
  CHECK (status IN ('RESERVED', 'SUBMITTED', 'FAILED', 'DEAD'));
ALTER TABLE abc_private.execution_journal
  ADD CONSTRAINT execution_journal_state_consistency CHECK (
    (status = 'SUBMITTED'
      AND transaction_hash IS NOT NULL
      AND transaction_hash ~ '^0x[0-9a-fA-F]{64}$'
      AND submitted_at IS NOT NULL
      AND failure_reason IS NULL)
    OR (status = 'DEAD'
      AND transaction_hash IS NOT NULL
      AND transaction_hash ~ '^0x[0-9a-fA-F]{64}$'
      AND submitted_at IS NOT NULL
      AND failure_reason IS NOT NULL)
    OR (status = 'FAILED'
      AND transaction_hash IS NULL
      AND submitted_at IS NULL
      AND failure_reason IS NOT NULL)
    OR (status = 'RESERVED'
      AND transaction_hash IS NULL
      AND submitted_at IS NULL
      AND failure_reason IS NULL)
  );
