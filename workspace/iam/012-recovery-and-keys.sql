BEGIN;
DO $$ BEGIN IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='iam_recovery') THEN CREATE ROLE iam_recovery NOLOGIN NOSUPERUSER NOBYPASSRLS; END IF; END $$;
CREATE TABLE iam.recovery_credentials(user_id uuid PRIMARY KEY REFERENCES pm_workspace.users(identity_id),salt text NOT NULL,password_hash text NOT NULL,
 sealed_totp text NOT NULL,certificate_fingerprint text NOT NULL,last_counter bigint,enabled boolean NOT NULL DEFAULT true);
CREATE TABLE iam.recovery_attempts(id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,user_id uuid,at timestamptz NOT NULL DEFAULT now(),succeeded boolean NOT NULL DEFAULT false);
CREATE INDEX recovery_attempt_window ON iam.recovery_attempts(user_id,at);
CREATE TABLE iam.recovery_sessions(token_hash text PRIMARY KEY,user_id uuid NOT NULL REFERENCES iam.recovery_credentials(user_id),certificate_fingerprint text NOT NULL,expires_at timestamptz NOT NULL);
CREATE TABLE iam.security_alerts(id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,at timestamptz NOT NULL DEFAULT now(),actor_id uuid,kind text NOT NULL,acknowledged_at timestamptz);
CREATE TABLE iam.signing_keys(kid text PRIMARY KEY,public_key text NOT NULL,created_at timestamptz NOT NULL,retired_at timestamptz,valid_until timestamptz,revoked_at timestamptz);
CREATE UNIQUE INDEX one_active_signing_key ON iam.signing_keys((true)) WHERE retired_at IS NULL AND revoked_at IS NULL;
DO $$ DECLARE t text; BEGIN FOREACH t IN ARRAY ARRAY['recovery_credentials','recovery_attempts','recovery_sessions','security_alerts','signing_keys'] LOOP
 EXECUTE format('ALTER TABLE iam.%I ENABLE ROW LEVEL SECURITY',t);EXECUTE format('ALTER TABLE iam.%I FORCE ROW LEVEL SECURITY',t);
 EXECUTE format('CREATE POLICY iam_recovery_control ON iam.%I TO iam_recovery USING(true) WITH CHECK(true)',t);
END LOOP; END $$;
CREATE POLICY iam_security_control ON iam.security_alerts TO iam_provisioner USING(true) WITH CHECK(true);
CREATE POLICY iam_signing_control ON iam.signing_keys TO iam_provisioner USING(true) WITH CHECK(true);
GRANT USAGE ON SCHEMA iam,pm_workspace TO iam_recovery;
GRANT SELECT,INSERT,UPDATE ON iam.recovery_credentials,iam.recovery_attempts,iam.recovery_sessions,iam.security_alerts TO iam_recovery;
GRANT SELECT,UPDATE ON iam.control_state,iam.execution_authorizations TO iam_recovery;
CREATE POLICY iam_recovery_maintenance ON iam.control_state TO iam_recovery USING(true) WITH CHECK(true);
CREATE POLICY iam_recovery_execution ON iam.execution_authorizations TO iam_recovery USING(true) WITH CHECK(true);
GRANT SELECT(identity_id,protected_recovery,lifecycle) ON pm_workspace.users TO iam_recovery;
CREATE POLICY iam_recovery_identity ON pm_workspace.users FOR SELECT TO iam_recovery USING(protected_recovery);
GRANT iam_audit_writer TO iam_recovery;
GRANT USAGE ON ALL SEQUENCES IN SCHEMA iam TO iam_recovery;
GRANT SELECT,INSERT,UPDATE ON iam.signing_keys,iam.security_alerts TO iam_provisioner;
COMMIT;
