BEGIN;
DO $$ BEGIN IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='iam_authority') THEN CREATE ROLE iam_authority NOLOGIN NOSUPERUSER NOBYPASSRLS; END IF; END $$;
GRANT USAGE ON SCHEMA iam,pm_workspace TO iam_authority;
GRANT SELECT(identity_id,lifecycle,protected_recovery,authorization_version,identity_type) ON pm_workspace.users TO iam_authority;
GRANT SELECT(id,workspace_id) ON pm_workspace.features TO iam_authority;
GRANT SELECT ON iam.sessions,iam.provider_links,iam.role_assignments,iam.capability_grants,iam.resource_responsibilities,iam.tracker_project_links TO iam_authority;
CREATE POLICY iam_authority_identity ON pm_workspace.users FOR SELECT TO iam_authority USING(true);
CREATE POLICY iam_authority_project ON pm_workspace.features FOR SELECT TO iam_authority USING(true);
DO $$ DECLARE t text; BEGIN FOREACH t IN ARRAY ARRAY['sessions','provider_links','role_assignments','capability_grants','resource_responsibilities','tracker_project_links'] LOOP
 EXECUTE format('CREATE POLICY iam_authority_read ON iam.%I FOR SELECT TO iam_authority USING(true)',t);
END LOOP; END $$;
-- Dedicated non-login, non-owner authority role: forced RLS never relies on a
-- superuser function owner or bypass privileges in the application runtime.
GRANT CREATE ON SCHEMA iam TO iam_authority;
ALTER FUNCTION iam.project_access(uuid,uuid,boolean) OWNER TO iam_authority;
ALTER FUNCTION iam.scoped_project_access(uuid,boolean) OWNER TO iam_authority;
ALTER FUNCTION iam.tracker_access(bigint,boolean) OWNER TO iam_authority;
REVOKE CREATE ON SCHEMA iam FROM iam_authority;
GRANT EXECUTE ON FUNCTION iam.project_access(uuid,uuid,boolean),iam.scoped_project_access(uuid,boolean),iam.tracker_access(bigint,boolean) TO iam_authority;
COMMIT;
