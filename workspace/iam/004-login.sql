BEGIN;
CREATE TABLE iam.login_requests(
 state_hash text PRIMARY KEY,browser_hash text NOT NULL,sealed text NOT NULL,expires_at timestamptz NOT NULL);
ALTER TABLE iam.sessions ADD COLUMN sealed_provider_tokens text;
REVOKE ALL ON iam.login_requests FROM PUBLIC;
COMMIT;
