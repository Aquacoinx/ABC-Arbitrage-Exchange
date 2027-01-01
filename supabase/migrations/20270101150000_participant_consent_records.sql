CREATE TABLE IF NOT EXISTS abc_private.participant_consents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  auth_user_id uuid NOT NULL,
  terms_version text NOT NULL CHECK (length(terms_version) BETWEEN 1 AND 80),
  terms_sha256 text NOT NULL CHECK (terms_sha256 ~ '^[a-f0-9]{64}$'),
  privacy_version text NOT NULL CHECK (length(privacy_version) BETWEEN 1 AND 80),
  privacy_sha256 text NOT NULL CHECK (privacy_sha256 ~ '^[a-f0-9]{64}$'),
  accepted_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  country_code text CHECK (country_code IS NULL OR country_code ~ '^[A-Z]{2}$'),
  user_agent text CHECK (user_agent IS NULL OR length(user_agent) <= 500),
  UNIQUE (auth_user_id, terms_version, privacy_version)
);
ALTER TABLE abc_private.participant_consents ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON abc_private.participant_consents FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT ON abc_private.participant_consents TO service_role;
CREATE OR REPLACE FUNCTION abc_private.prevent_participant_consent_mutation()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  RAISE EXCEPTION 'participant consent records are append-only';
END;
$$;
DROP TRIGGER IF EXISTS participant_consents_immutable ON abc_private.participant_consents;
CREATE TRIGGER participant_consents_immutable
BEFORE UPDATE OR DELETE ON abc_private.participant_consents
FOR EACH ROW EXECUTE FUNCTION abc_private.prevent_participant_consent_mutation();
