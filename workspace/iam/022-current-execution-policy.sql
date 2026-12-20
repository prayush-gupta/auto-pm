BEGIN;
CREATE TABLE iam.project_execution_policies(
 project_id uuid PRIMARY KEY REFERENCES pm_workspace.features(id),workspace_id uuid NOT NULL REFERENCES iam.workspaces(id),
 actions jsonb NOT NULL CHECK(jsonb_typeof(actions)='array'),integration_actions jsonb NOT NULL CHECK(jsonb_typeof(integration_actions)='array'),
 enabled boolean NOT NULL DEFAULT false,version bigint NOT NULL DEFAULT 1,
 authorized_by uuid REFERENCES pm_workspace.users(identity_id),updated_at timestamptz NOT NULL DEFAULT now());
ALTER TABLE iam.project_execution_policies ENABLE ROW LEVEL SECURITY;
ALTER TABLE iam.project_execution_policies FORCE ROW LEVEL SECURITY;
CREATE POLICY project_policy_control ON iam.project_execution_policies TO iam_provisioner USING(true) WITH CHECK(true);
CREATE POLICY project_policy_authority ON iam.project_execution_policies FOR SELECT TO iam_authority USING(true);
REVOKE ALL ON iam.project_execution_policies FROM PUBLIC;
GRANT SELECT,INSERT,UPDATE ON iam.project_execution_policies TO iam_provisioner;
GRANT SELECT ON iam.project_execution_policies TO iam_authority;
-- Existing authorizations do not acquire a policy version retroactively.
ALTER TABLE iam.execution_authorizations ADD COLUMN project_policy_version bigint;
ALTER TABLE iam.execution_authorizations ALTER COLUMN project_policy_version SET DEFAULT 1;
CREATE FUNCTION iam.execution_policy_valid(project uuid,workspace uuid,operation text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT EXISTS(SELECT 1 FROM iam.execution_authorizations e
 JOIN iam.project_execution_policies p ON p.project_id=e.project_id AND p.workspace_id=e.workspace_id
 JOIN iam.agent_policies a ON a.id=e.policy_id AND a.service_id=e.service_id
 JOIN pm_workspace.users u ON u.identity_id=e.user_id JOIN pm_workspace.users s ON s.identity_id=e.service_id
 WHERE e.id::text=current_setting('iam.execution_id',true) AND e.project_id=project AND e.workspace_id=workspace
 AND e.user_id::text=current_setting('iam.actor_id',true) AND e.authorization_version=u.authorization_version
 AND u.lifecycle='active' AND s.lifecycle='active' AND e.revoked_at IS NULL AND e.expires_at>statement_timestamp()
 AND p.enabled AND p.version=e.project_policy_version AND a.enabled AND a.version=e.policy_version
 AND a.project_id=project AND a.workspace_id=workspace AND p.actions ? operation AND p.integration_actions ? operation
 AND e.actions ? operation AND e.project_actions ? operation AND e.integration_actions ? operation AND a.actions ? operation AND e.agent_actions ? operation
 AND e.resources ? current_setting('iam.resource_id',true)
 AND NOT EXISTS(SELECT 1 FROM iam.revocations r WHERE r.execution_id=e.id))
$$;
GRANT CREATE ON SCHEMA iam TO iam_authority;
ALTER FUNCTION iam.execution_policy_valid(uuid,uuid,text) OWNER TO iam_authority;
REVOKE CREATE ON SCHEMA iam FROM iam_authority;
REVOKE ALL ON FUNCTION iam.execution_policy_valid(uuid,uuid,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION iam.execution_policy_valid(uuid,uuid,text) TO iam_authority;
-- Guard the existing evaluator in-place so dependent table policies keep the
-- same function identity. Web requests without an execution still use normal RBAC.
DO $$ DECLARE definition text; BEGIN
 definition:=pg_get_functiondef('iam.project_access(uuid,uuid,boolean)'::regprocedure);
 IF strpos(definition,'rule:=CASE operation')=0 THEN RAISE EXCEPTION 'Unexpected permission evaluator; manual migration review required'; END IF;
 definition:=replace(definition,'rule:=CASE operation',
  'IF nullif(current_setting(''iam.execution_id'',true),'''') IS NOT NULL AND NOT iam.execution_policy_valid(project,workspace,operation) THEN RETURN false; END IF; rule:=CASE operation');
 EXECUTE definition;
END $$;
COMMIT;
