BEGIN;
CREATE TABLE IF NOT EXISTS pm_live.producer_secrets(source text PRIMARY KEY,sealed text NOT NULL,updated_at timestamptz NOT NULL DEFAULT now());
GRANT SELECT,INSERT,UPDATE ON pm_live.producer_secrets TO autopm_p3_reviewer;
REVOKE ALL ON pm_live.producer_secrets FROM PUBLIC;
COMMIT;
