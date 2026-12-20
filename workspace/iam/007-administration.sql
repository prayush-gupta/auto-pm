BEGIN;
CREATE TABLE iam.independent_authorizations(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),actor_id uuid NOT NULL REFERENCES pm_workspace.users(identity_id),
 target_id uuid NOT NULL REFERENCES pm_workspace.users(identity_id),operation text NOT NULL,
 expires_at timestamptz NOT NULL,consumed_at timestamptz,created_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE iam.resource_responsibilities(
 project_id uuid NOT NULL REFERENCES pm_workspace.features(id),kind text NOT NULL,resource_id text NOT NULL,
 version text NOT NULL,initiator_id uuid REFERENCES pm_workspace.users(identity_id),submitter_id uuid REFERENCES pm_workspace.users(identity_id),
 execution_identity_id uuid REFERENCES pm_workspace.users(identity_id),owner_id uuid REFERENCES pm_workspace.users(identity_id),
 authors uuid[] NOT NULL DEFAULT '{}',assignees uuid[] NOT NULL DEFAULT '{}',reviewers uuid[] NOT NULL DEFAULT '{}',
 approved_version text,PRIMARY KEY(project_id,kind,resource_id));
CREATE TABLE iam.resource_decisions(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),project_id uuid NOT NULL,kind text NOT NULL,resource_id text NOT NULL,
 version text NOT NULL,actor_id uuid NOT NULL REFERENCES pm_workspace.users(identity_id),decision text NOT NULL,
 at timestamptz NOT NULL DEFAULT now(),FOREIGN KEY(project_id,kind,resource_id) REFERENCES iam.resource_responsibilities(project_id,kind,resource_id));
CREATE TABLE iam.tracker_project_links(
 tracker_instance text NOT NULL,tracker_project_id bigint NOT NULL,project_id uuid NOT NULL REFERENCES pm_workspace.features(id),
 verified_at timestamptz NOT NULL,PRIMARY KEY(tracker_instance,tracker_project_id,project_id));
CREATE TABLE iam.migration_journal(
 step text NOT NULL,source_key text NOT NULL,input_hash text NOT NULL,result jsonb NOT NULL,
 completed_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(step,source_key));
CREATE TABLE iam.control_state(id integer PRIMARY KEY CHECK(id=1),maintenance boolean NOT NULL DEFAULT true,
 provisioning_frozen boolean NOT NULL DEFAULT true,reconciliation_mode text NOT NULL DEFAULT 'observe'
 CHECK(reconciliation_mode IN ('observe','dry-run','correct','automatic')));
INSERT INTO iam.control_state(id) VALUES(1);
REVOKE ALL ON ALL TABLES IN SCHEMA iam FROM PUBLIC;
COMMIT;
