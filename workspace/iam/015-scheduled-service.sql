BEGIN;
CREATE TABLE iam.service_grants(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),service_id uuid NOT NULL REFERENCES pm_workspace.users(identity_id),
 workspace_id uuid NOT NULL REFERENCES iam.workspaces(id),project_id uuid NOT NULL REFERENCES pm_workspace.features(id),
 actions jsonb NOT NULL,resources jsonb NOT NULL,credential_ref text NOT NULL,
 expires_at timestamptz NOT NULL,revoked_at timestamptz,version bigint NOT NULL DEFAULT 1,
 authorized_by uuid NOT NULL REFERENCES pm_workspace.users(identity_id),created_at timestamptz NOT NULL DEFAULT now());
ALTER TABLE iam.execution_authorizations ADD COLUMN service_grant_id uuid REFERENCES iam.service_grants(id);
ALTER TABLE iam.execution_authorizations ADD COLUMN service_grant_version bigint;
ALTER TABLE iam.service_grants ENABLE ROW LEVEL SECURITY;
ALTER TABLE iam.service_grants FORCE ROW LEVEL SECURITY;
CREATE POLICY iam_service_control ON iam.service_grants TO iam_provisioner USING(true) WITH CHECK(true);
REVOKE ALL ON iam.service_grants FROM PUBLIC;
GRANT SELECT,INSERT,UPDATE ON iam.service_grants TO iam_provisioner;
COMMIT;
