-- Transaction authorization evidence must never be rewritten after reservation.
CREATE OR REPLACE FUNCTION abc_private.prevent_execution_request_payload_change()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF OLD.request_payload IS NOT NULL
     AND NEW.request_payload IS DISTINCT FROM OLD.request_payload THEN
    RAISE EXCEPTION 'execution request payload is immutable';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER execution_journal_request_payload_immutable
BEFORE UPDATE OF request_payload ON abc_private.execution_journal
FOR EACH ROW
EXECUTE FUNCTION abc_private.prevent_execution_request_payload_change();

REVOKE ALL ON FUNCTION abc_private.prevent_execution_request_payload_change() FROM PUBLIC, anon, authenticated;
