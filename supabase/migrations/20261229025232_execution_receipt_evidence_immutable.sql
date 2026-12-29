-- Receipt evidence is append-only and must bind to the submitted journal row.
CREATE OR REPLACE FUNCTION abc_private.guard_execution_receipt_reconciliation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  journal_row abc_private.execution_journal%ROWTYPE;
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'execution receipt evidence is immutable';
  END IF;
  SELECT * INTO journal_row
    FROM abc_private.execution_journal
   WHERE id = NEW.execution_journal_id
   FOR KEY SHARE;
  IF NOT FOUND
     OR journal_row.status <> 'SUBMITTED'
     OR journal_row.transaction_hash IS NULL
     OR lower(journal_row.transaction_hash) <> lower(NEW.transaction_hash)
     OR lower(NEW.receipt_evidence->>'transactionHash') <> lower(NEW.transaction_hash)
     OR NEW.receipt_evidence->>'status' <> 'FINALIZED_SUCCESS'
     OR NEW.receipt_evidence->>'chainId' <> '4663' THEN
    RAISE EXCEPTION 'receipt evidence does not match a submitted execution';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER execution_receipt_reconciliation_guard
  BEFORE INSERT OR UPDATE OR DELETE
  ON abc_private.execution_receipt_reconciliations
  FOR EACH ROW
  EXECUTE FUNCTION abc_private.guard_execution_receipt_reconciliation();
REVOKE EXECUTE ON FUNCTION abc_private.guard_execution_receipt_reconciliation() FROM PUBLIC, anon, authenticated;
