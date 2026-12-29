-- Durable, private idempotency journal for the ABC execution controller.
-- This records authorization attempts and broadcast outcomes; it does not enable execution.
CREATE TABLE abc_private.execution_journal (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  idempotency_key text NOT NULL UNIQUE
    CHECK (idempotency_key ~ '^[A-Za-z0-9:_-]{16,128}$'),
  request_hash text NOT NULL CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  status text NOT NULL DEFAULT 'RESERVED'
    CHECK (status IN ('RESERVED', 'SUBMITTED', 'FAILED')),
  transaction_hash text,
  failure_reason text,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  submitted_at timestamptz,
  CHECK (
    (status = 'SUBMITTED' AND transaction_hash ~ '^0x[0-9a-fA-F]{64}$' AND submitted_at IS NOT NULL AND failure_reason IS NULL)
    OR (status = 'FAILED' AND transaction_hash IS NULL AND submitted_at IS NULL AND failure_reason IS NOT NULL)
    OR (status = 'RESERVED' AND transaction_hash IS NULL AND submitted_at IS NULL AND failure_reason IS NULL)
  )
);
CREATE UNIQUE INDEX execution_journal_transaction_hash_unique
  ON abc_private.execution_journal (lower(transaction_hash))
  WHERE transaction_hash IS NOT NULL;
CREATE INDEX execution_journal_status_created
  ON abc_private.execution_journal (status, created_at);
ALTER TABLE abc_private.execution_journal ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE abc_private.execution_journal FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON TABLE abc_private.execution_journal TO service_role;
