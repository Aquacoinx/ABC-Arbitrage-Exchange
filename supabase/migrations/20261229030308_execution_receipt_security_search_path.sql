CREATE OR REPLACE FUNCTION abc_private.prevent_execution_request_payload_change()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF NEW.request_payload IS DISTINCT FROM OLD.request_payload THEN
    RAISE EXCEPTION 'execution request payload is immutable';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION abc_private.prevent_execution_request_payload_change() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION abc_private.guard_execution_receipt_reconciliation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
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
REVOKE EXECUTE ON FUNCTION abc_private.guard_execution_receipt_reconciliation() FROM PUBLIC, anon, authenticated;
