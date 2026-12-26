-- Reduce service_role grants on private operational tables to the statements
-- used by the server-side workflows. It must not delete, truncate, or alter
-- schema-level triggers/constraints on these records.
REVOKE ALL ON TABLE
  abc_private.settlement_intents,
  abc_private.creator_fee_claim_receipts,
  abc_private.creator_fee_scan_state
FROM service_role;

GRANT SELECT, INSERT, UPDATE ON TABLE abc_private.settlement_intents TO service_role;
GRANT SELECT, INSERT ON TABLE abc_private.creator_fee_claim_receipts TO service_role;
GRANT SELECT, UPDATE ON TABLE abc_private.creator_fee_scan_state TO service_role;
