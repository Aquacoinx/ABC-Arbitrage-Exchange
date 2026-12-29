-- Persist independently verified, finalized receipts without changing execution or settlement state.
CREATE TABLE abc_private.execution_receipt_reconciliations (
  execution_journal_id uuid PRIMARY KEY
    REFERENCES abc_private.execution_journal(id) ON DELETE RESTRICT,
  transaction_hash text NOT NULL
    CHECK (transaction_hash ~ '^0x[0-9a-fA-F]{64}$'),
  receipt_evidence jsonb NOT NULL
    CHECK (jsonb_typeof(receipt_evidence) = 'object'
      AND receipt_evidence->>'status' = 'FINALIZED_SUCCESS'),
  verified_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE UNIQUE INDEX execution_receipt_reconciliations_hash_unique
  ON abc_private.execution_receipt_reconciliations (lower(transaction_hash));
ALTER TABLE abc_private.execution_receipt_reconciliations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE abc_private.execution_receipt_reconciliations FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT ON TABLE abc_private.execution_receipt_reconciliations TO service_role;

CREATE OR REPLACE FUNCTION abc_private.prevent_execution_request_payload_change()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.request_payload IS DISTINCT FROM OLD.request_payload THEN
    RAISE EXCEPTION 'execution request payload is immutable';
  END IF;
  RETURN NEW;
END;
$$;
