-- Initial project boundary only; remaining 105-relation inventory is NOT migrated.
BEGIN;
CREATE OR REPLACE FUNCTION iam.project_access(project uuid,workspace uuid,write_access boolean)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT workspace IS NOT NULL
 AND current_setting('iam.workspace_id',true)=workspace::text
 AND current_setting('iam.project_id',true)=project::text
 AND EXISTS(
  SELECT 1 FROM pm_workspace.users u
  JOIN iam.sessions s ON s.user_id=u.identity_id
  JOIN iam.provider_links p ON p.user_id=u.identity_id AND p.issuer=s.issuer AND p.subject=s.subject
  JOIN iam.role_assignments a ON a.user_id=u.identity_id
  WHERE u.identity_id::text=current_setting('iam.actor_id',true)
  AND s.id::text=current_setting('iam.session_id',true)
  AND u.lifecycle='active' AND NOT u.protected_recovery
  AND s.revoked_at IS NULL AND s.expires_at>statement_timestamp()
  AND s.verified_at>statement_timestamp()-interval '60 seconds' AND p.enabled
  AND a.revoked_at IS NULL AND a.workspace_id=workspace
  AND (a.scope='workspace' OR (a.scope='project' AND a.project_id=project))
  AND CASE WHEN write_access THEN a.role='project_manager'
      ELSE a.role IN ('project_manager','contributor','approver','viewer') END
 );
$$;
REVOKE ALL ON FUNCTION iam.project_access(uuid,uuid,boolean) FROM PUBLIC;
ALTER TABLE pm_workspace.features ENABLE ROW LEVEL SECURITY;
ALTER TABLE pm_workspace.features FORCE ROW LEVEL SECURITY;
CREATE POLICY iam_project_read ON pm_workspace.features FOR SELECT
 USING(iam.project_access(id,workspace_id,false));
-- Initial configuration writes only for PM; resource-owned contributor writes need
-- narrower operation-specific stored procedures and are not granted by this policy.
CREATE POLICY iam_project_update ON pm_workspace.features FOR UPDATE
 USING(iam.project_access(id,workspace_id,true)) WITH CHECK(iam.project_access(id,workspace_id,true));
-- INSERT and DELETE remain denied until explicitly mapped administrative procedures.
COMMIT;
