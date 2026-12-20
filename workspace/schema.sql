CREATE SCHEMA IF NOT EXISTS pm_workspace;
CREATE TABLE IF NOT EXISTS pm_workspace.app_config(id integer PRIMARY KEY CHECK(id=1),title text NOT NULL,require_login boolean NOT NULL);
ALTER TABLE pm_workspace.app_config ADD COLUMN IF NOT EXISTS settings jsonb NOT NULL DEFAULT '{}'::jsonb;
INSERT INTO pm_workspace.app_config(id,title,require_login) VALUES(1,'Auto-PM',true) ON CONFLICT DO NOTHING;
CREATE TABLE IF NOT EXISTS pm_workspace.users(login text PRIMARY KEY,role text NOT NULL CHECK(role IN ('member','admin')),salt text NOT NULL,hash text NOT NULL,enabled boolean DEFAULT true NOT NULL);
CREATE TABLE IF NOT EXISTS pm_workspace.sessions(key text PRIMARY KEY,login text NOT NULL REFERENCES pm_workspace.users(login),expires timestamptz NOT NULL);
GRANT SELECT,UPDATE ON pm_workspace.app_config TO autopm_p3_reviewer;
GRANT SELECT,INSERT,UPDATE ON pm_workspace.users TO autopm_p3_reviewer;
ALTER TABLE pm_workspace.sessions ADD COLUMN IF NOT EXISTS cleanup_archived_at timestamptz;
GRANT UPDATE(cleanup_archived_at) ON pm_workspace.sessions TO autopm_p3_reviewer;
GRANT SELECT,INSERT,DELETE ON pm_workspace.sessions TO autopm_p3_reviewer;
CREATE TABLE IF NOT EXISTS pm_workspace.session_cleanup_receipts(
 operation_id uuid PRIMARY KEY, recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 actor text NOT NULL, action text NOT NULL CHECK(action IN ('archive','restore','purge')),
 affected integer NOT NULL CHECK(affected BETWEEN 1 AND 500)
);
GRANT INSERT(operation_id,actor,action,affected) ON pm_workspace.session_cleanup_receipts TO autopm_p3_reviewer;
ALTER TABLE pm_workspace.session_cleanup_receipts ENABLE ROW LEVEL SECURITY;
ALTER TABLE pm_workspace.session_cleanup_receipts FORCE ROW LEVEL SECURITY;
DO $$ BEGIN
 IF NOT EXISTS (SELECT FROM pg_policy WHERE polrelid='pm_workspace.session_cleanup_receipts'::regclass AND polname='legacy_cleanup_insert') THEN
  CREATE POLICY legacy_cleanup_insert ON pm_workspace.session_cleanup_receipts
   FOR INSERT TO autopm_p3_reviewer WITH CHECK(true);
 END IF;
END $$;
CREATE TABLE IF NOT EXISTS pm_workspace.connection_profiles(project uuid PRIMARY KEY, workspace_path text NOT NULL, feedback_path text NOT NULL,snapshots_path text NOT NULL, sealed text NOT NULL);
GRANT SELECT,INSERT,UPDATE,DELETE ON pm_workspace.connection_profiles TO autopm_p3_reviewer;
CREATE TABLE IF NOT EXISTS pm_workspace.features (
 id uuid PRIMARY KEY, name text NOT NULL, state text NOT NULL DEFAULT 'chat',
 version int NOT NULL DEFAULT 0, content jsonb NOT NULL DEFAULT '{}',
 created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
);
-- Additive migration; also included in schema.sql for fresh installations.
CREATE TABLE IF NOT EXISTS pm_workspace.project_api_keys (
 id uuid PRIMARY KEY,
 project uuid REFERENCES pm_workspace.features(id) ON DELETE CASCADE,
 label text NOT NULL CHECK (length(label) BETWEEN 1 AND 100),
 base_url text NOT NULL,
 sealed text,
 encryption_key_version integer NOT NULL DEFAULT 1 CHECK (encryption_key_version > 0),
 last_four text NOT NULL CHECK (length(last_four) <= 4),
 configuration_revision bigint NOT NULL DEFAULT 1 CHECK (configuration_revision > 0),
 updated_at timestamptz NOT NULL DEFAULT now(),
 deleted_at timestamptz,
 CHECK ((deleted_at IS NULL) = (sealed IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS project_api_keys_project ON pm_workspace.project_api_keys(project);
REVOKE ALL ON pm_workspace.project_api_keys FROM PUBLIC;
GRANT SELECT,INSERT,UPDATE ON pm_workspace.project_api_keys TO autopm_p3_reviewer;
CREATE TABLE IF NOT EXISTS pm_workspace.platform_api_key_events (
 id bigserial PRIMARY KEY,actor text NOT NULL,action text NOT NULL CHECK(action IN ('saved','deleted')),
 key_id uuid NOT NULL REFERENCES pm_workspace.project_api_keys(id),created_at timestamptz NOT NULL DEFAULT now()
);
REVOKE ALL ON pm_workspace.platform_api_key_events FROM PUBLIC;
GRANT SELECT,INSERT ON pm_workspace.platform_api_key_events TO autopm_p3_reviewer;
GRANT USAGE ON SEQUENCE pm_workspace.platform_api_key_events_id_seq TO autopm_p3_reviewer;

CREATE TABLE IF NOT EXISTS pm_workspace.package_links(wp_id bigint PRIMARY KEY, project uuid NOT NULL REFERENCES pm_workspace.features(id));
GRANT SELECT,INSERT,DELETE ON pm_workspace.package_links TO autopm_p3_reviewer;
CREATE UNIQUE INDEX IF NOT EXISTS pm_workspace_features_outline_identity
 ON pm_workspace.features ((content->>'outlineIdentity'))
 WHERE coalesce(content->>'outlineIdentity','') <> '';
CREATE TABLE IF NOT EXISTS pm_workspace.events (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, project uuid NOT NULL REFERENCES pm_workspace.features,
 at timestamptz NOT NULL DEFAULT now(), actor text NOT NULL, action text NOT NULL, detail jsonb NOT NULL DEFAULT '{}'
);
CREATE TABLE IF NOT EXISTS pm_workspace.lifecycle_operations (
 id uuid PRIMARY KEY, project uuid NOT NULL REFERENCES pm_workspace.features,
 actor text NOT NULL, kind text NOT NULL, request_key text NOT NULL, input jsonb NOT NULL,
 state text NOT NULL DEFAULT 'queued' CHECK(state IN ('queued','running','succeeded','failed')),
 dispatch_after timestamptz NOT NULL DEFAULT now(), attempts int NOT NULL DEFAULT 0,
 started_at timestamptz, execution_id text, step_execution_id text, step_position int NOT NULL DEFAULT 0, result jsonb,
 UNIQUE(project,actor,kind,request_key)
);
CREATE INDEX IF NOT EXISTS lifecycle_operations_dispatch
 ON pm_workspace.lifecycle_operations(dispatch_after) WHERE state='queued';
ALTER TABLE pm_workspace.lifecycle_operations ADD COLUMN IF NOT EXISTS owner_token uuid;
ALTER TABLE pm_workspace.lifecycle_operations ADD COLUMN IF NOT EXISTS generation bigint NOT NULL DEFAULT 0;
ALTER TABLE pm_workspace.lifecycle_operations ADD COLUMN IF NOT EXISTS lease_until timestamptz;
ALTER TABLE pm_workspace.lifecycle_operations ADD COLUMN IF NOT EXISTS heartbeat_at timestamptz;
GRANT SELECT,INSERT,UPDATE ON pm_workspace.lifecycle_operations TO autopm_p3_reviewer;
CREATE TABLE IF NOT EXISTS pm_workspace.passages (
 project uuid REFERENCES pm_workspace.features, doc uuid, revision text, part int, body text NOT NULL,
 model text NOT NULL, vector real[] NOT NULL, PRIMARY KEY(project,doc,part)
);
CREATE TABLE IF NOT EXISTS pm_workspace.artifact_answer_queue (
 project uuid NOT NULL REFERENCES pm_workspace.features ON DELETE CASCADE,
 artifact text NOT NULL, run_id text NOT NULL, questions jsonb NOT NULL,
 answers jsonb NOT NULL, queued_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(project,artifact)
);
GRANT SELECT, INSERT, UPDATE, DELETE ON pm_workspace.artifact_answer_queue TO autopm_p3_reviewer;
REVOKE ALL ON SCHEMA pm_workspace FROM PUBLIC;
GRANT USAGE ON SCHEMA pm_workspace TO autopm_p3_reviewer;
GRANT SELECT,INSERT,UPDATE ON pm_workspace.features TO autopm_p3_reviewer;
GRANT SELECT,INSERT ON pm_workspace.events TO autopm_p3_reviewer;
GRANT USAGE ON ALL SEQUENCES IN SCHEMA pm_workspace TO autopm_p3_reviewer;
GRANT SELECT,INSERT,UPDATE,DELETE ON pm_workspace.passages TO autopm_p3_reviewer;
