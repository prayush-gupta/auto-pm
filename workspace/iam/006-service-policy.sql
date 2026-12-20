BEGIN;
ALTER TABLE pm_workspace.users ADD COLUMN identity_type text NOT NULL DEFAULT 'human' CHECK(identity_type IN ('human','service','agent'));
CREATE TABLE iam.agent_policies(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),service_id uuid NOT NULL REFERENCES pm_workspace.users(identity_id),
 workspace_id uuid NOT NULL REFERENCES iam.workspaces(id),project_id uuid NOT NULL REFERENCES pm_workspace.features(id),
 actions jsonb NOT NULL,enabled boolean NOT NULL DEFAULT false,version bigint NOT NULL DEFAULT 1);
ALTER TABLE iam.execution_authorizations ADD COLUMN session_id uuid REFERENCES iam.sessions(id);
ALTER TABLE iam.execution_authorizations ADD COLUMN policy_id uuid REFERENCES iam.agent_policies(id);
ALTER TABLE iam.execution_authorizations ADD COLUMN policy_version bigint;
REVOKE ALL ON iam.agent_policies FROM PUBLIC;
COMMIT;
