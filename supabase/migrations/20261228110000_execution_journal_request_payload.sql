-- Preserve the exact transaction terms associated with each execution reservation.
-- Existing rows remain NULL and are intentionally not eligible for automated reconciliation.
ALTER TABLE abc_private.execution_journal
  ADD COLUMN request_payload jsonb;
ALTER TABLE abc_private.execution_journal
  ADD CONSTRAINT execution_journal_request_payload_object
  CHECK (request_payload IS NULL OR jsonb_typeof(request_payload) = 'object');
COMMENT ON COLUMN abc_private.execution_journal.request_payload IS
  'Immutable transaction terms used to verify a submitted transaction; NULL legacy rows require manual review.';
