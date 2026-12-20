BEGIN;
DO $$ BEGIN IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='iam_project_creator') THEN
 CREATE ROLE iam_project_creator NOLOGIN NOSUPERUSER NOBYPASSRLS;
END IF; END $$;
GRANT USAGE ON SCHEMA iam,pm_workspace TO iam_project_creator;
GRANT SELECT(identity_id,lifecycle,protected_recovery) ON pm_workspace.users TO iam_project_creator;
GRANT SELECT ON iam.sessions,iam.provider_links,iam.role_assignments TO iam_project_creator;
GRANT INSERT,SELECT(id,workspace_id) ON pm_workspace.features TO iam_project_creator;
GRANT INSERT ON iam.role_assignments TO iam_project_creator;
CREATE POLICY iam_project_creator_users ON pm_workspace.users FOR SELECT TO iam_project_creator USING(true);
CREATE POLICY iam_project_creator_projects ON pm_workspace.features FOR SELECT TO iam_project_creator USING(true);
CREATE POLICY iam_project_creator_insert ON pm_workspace.features FOR INSERT TO iam_project_creator WITH CHECK(true);
CREATE POLICY iam_project_creator_roles ON iam.role_assignments TO iam_project_creator USING(true) WITH CHECK(true);
CREATE POLICY iam_project_creator_sessions ON iam.sessions FOR SELECT TO iam_project_creator USING(true);
CREATE POLICY iam_project_creator_provider ON iam.provider_links FOR SELECT TO iam_project_creator USING(true);
CREATE FUNCTION iam.create_interface_project(workspace uuid,settings jsonb) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE actor uuid:=nullif(current_setting('iam.actor_id',true),'')::uuid;
 session uuid:=nullif(current_setting('iam.session_id',true),'')::uuid;
 project uuid:=gen_random_uuid();
BEGIN
 IF NOT EXISTS(SELECT 1 FROM pm_workspace.users u JOIN iam.sessions s ON s.user_id=u.identity_id
 JOIN iam.provider_links p ON p.user_id=u.identity_id AND p.issuer=s.issuer AND p.subject=s.subject
 WHERE u.identity_id=actor AND u.lifecycle='active' AND NOT u.protected_recovery AND p.enabled
 AND s.id=session AND s.revoked_at IS NULL AND s.expires_at>statement_timestamp() AND s.verified_at>statement_timestamp()-interval '60 seconds')
 OR NOT EXISTS(SELECT 1 FROM iam.role_assignments a WHERE a.user_id=actor AND a.revoked_at IS NULL
 AND (a.role='administrator' AND a.scope='platform' OR a.role='project_manager' AND a.scope='workspace' AND a.workspace_id=workspace))
 THEN RAISE EXCEPTION 'Project creation denied'; END IF;
 INSERT INTO pm_workspace.features(id,name,workspace_id,content) VALUES(project,'Untitled idea',workspace,
 jsonb_build_object('settings',settings,'history','[]'::jsonb,'questions','[]'::jsonb,'feedback','[]'::jsonb,'pages','[]'::jsonb));
 INSERT INTO iam.role_assignments(user_id,role,scope,workspace_id,project_id,granted_by)
 VALUES(actor,'project_manager','project',workspace,project,actor);
 RETURN project;
END $$;
GRANT CREATE ON SCHEMA iam TO iam_project_creator;
ALTER FUNCTION iam.create_interface_project(uuid,jsonb) OWNER TO iam_project_creator;
REVOKE CREATE ON SCHEMA iam FROM iam_project_creator;
REVOKE ALL ON FUNCTION iam.create_interface_project(uuid,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION iam.create_interface_project(uuid,jsonb) TO iam_provisioner;
COMMIT;
