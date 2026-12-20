-- Apply platform-api-keys.sql first. Shared credentials grant no project execution authority.
BEGIN;
CREATE OR REPLACE FUNCTION iam.platform_key_access(write_access boolean) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT iam.normal_operation_allowed() AND (
  (current_setting('iam.operation',true)='integrations.manage' AND EXISTS(
   SELECT 1 FROM iam.role_assignments a
   WHERE a.user_id::text=current_setting('iam.actor_id',true)
    AND a.scope='platform' AND a.role='administrator' AND a.revoked_at IS NULL
  )) OR (NOT write_access AND nullif(current_setting('iam.project_id',true),'') IS NOT NULL
    AND iam.scoped_project_access(nullif(current_setting('iam.project_id',true),'')::uuid,false))
 )
$$;
GRANT CREATE ON SCHEMA iam TO iam_authority;
ALTER FUNCTION iam.platform_key_access(boolean) OWNER TO iam_authority;
REVOKE CREATE ON SCHEMA iam FROM iam_authority;
REVOKE ALL ON FUNCTION iam.platform_key_access(boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION iam.platform_key_access(boolean) TO iam_application;
DROP POLICY IF EXISTS iam_platform_keys_read ON pm_workspace.project_api_keys;
CREATE POLICY iam_platform_keys_read ON pm_workspace.project_api_keys FOR SELECT TO iam_application
 USING(project IS NULL AND iam.platform_key_access(false));
DROP POLICY IF EXISTS iam_platform_keys_insert ON pm_workspace.project_api_keys;
CREATE POLICY iam_platform_keys_insert ON pm_workspace.project_api_keys FOR INSERT TO iam_application
 WITH CHECK(project IS NULL AND iam.platform_key_access(true));
DROP POLICY IF EXISTS iam_platform_keys_update ON pm_workspace.project_api_keys;
CREATE POLICY iam_platform_keys_update ON pm_workspace.project_api_keys FOR UPDATE TO iam_application
 USING(project IS NULL AND iam.platform_key_access(true))
 WITH CHECK(project IS NULL AND iam.platform_key_access(true));
-- Return only affected assignment labels; a platform request does not gain
-- general cross-project content access through the application database role.
GRANT SELECT(id,project) ON pm_workspace.project_api_keys TO iam_authority;
GRANT SELECT(name,content) ON pm_workspace.features TO iam_authority;
DROP POLICY IF EXISTS authority_platform_key_read ON pm_workspace.project_api_keys;
CREATE POLICY authority_platform_key_read ON pm_workspace.project_api_keys FOR SELECT TO iam_authority
 USING(project IS NULL);
CREATE OR REPLACE FUNCTION iam.platform_key_affected(key_uuid uuid) RETURNS TABLE(agent text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 IF NOT iam.platform_key_access(true) THEN
  RAISE EXCEPTION 'Platform API key administration required' USING ERRCODE='42501';
 END IF;
 IF NOT EXISTS(SELECT 1 FROM pm_workspace.project_api_keys k WHERE k.id=key_uuid AND k.project IS NULL) THEN RETURN; END IF;
 RETURN QUERY
  SELECT p.name||' / '||a.key FROM pm_workspace.features p
   CROSS JOIN LATERAL jsonb_each(coalesce(p.content#>'{settings,agentModels}','{}'::jsonb)) a
   WHERE a.value->>'key_id'=key_uuid::text
  UNION ALL
  SELECT p.name||' / Default chat' FROM pm_workspace.features p
   WHERE p.content#>>'{settings,modelDefaults,chatKeyId}'=key_uuid::text
  ORDER BY 1;
END
$$;
GRANT CREATE ON SCHEMA iam TO iam_authority;
ALTER FUNCTION iam.platform_key_affected(uuid) OWNER TO iam_authority;
REVOKE CREATE ON SCHEMA iam FROM iam_authority;
REVOKE ALL ON FUNCTION iam.platform_key_affected(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION iam.platform_key_affected(uuid) TO iam_application;
GRANT SELECT,INSERT ON pm_workspace.platform_api_key_events TO iam_application;
GRANT USAGE ON SEQUENCE pm_workspace.platform_api_key_events_id_seq TO iam_application;
ALTER TABLE pm_workspace.platform_api_key_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE pm_workspace.platform_api_key_events FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS iam_platform_key_audit ON pm_workspace.platform_api_key_events;
CREATE POLICY iam_platform_key_audit ON pm_workspace.platform_api_key_events TO iam_application
 USING(iam.platform_key_access(true)) WITH CHECK(iam.platform_key_access(true));
DROP POLICY IF EXISTS service_platform_key_audit ON pm_workspace.platform_api_key_events;
CREATE POLICY service_platform_key_audit ON pm_workspace.platform_api_key_events TO autopm_p3_reviewer
 USING(true) WITH CHECK(true);
COMMIT;
