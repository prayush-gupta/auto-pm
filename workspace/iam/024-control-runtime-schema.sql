-- Runtime assembly fix: grants already exist on the selected control tables.
-- Schema visibility does not grant access to credential columns or project data.
BEGIN;
GRANT USAGE ON SCHEMA pm_workspace TO iam_provisioner;
COMMIT;
BEGIN;
-- PostgreSQL row locks require UPDATE privilege. Keep that privilege out of the
-- control login: a non-login owner exposes only this bounded metadata lock.
DO $$ BEGIN IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='iam_metadata_locker') THEN
 CREATE ROLE iam_metadata_locker NOLOGIN NOSUPERUSER NOBYPASSRLS;
END IF; END $$;
GRANT USAGE ON SCHEMA iam,pm_workspace TO iam_metadata_locker;
GRANT SELECT(id,workspace_id),UPDATE(workspace_id) ON pm_workspace.features TO iam_metadata_locker;
CREATE POLICY iam_metadata_lock_read ON pm_workspace.features FOR SELECT TO iam_metadata_locker USING(true);
CREATE POLICY iam_metadata_lock_update ON pm_workspace.features FOR UPDATE TO iam_metadata_locker USING(true) WITH CHECK(false);
CREATE FUNCTION iam.lock_project_scope(project uuid) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE workspace uuid;
BEGIN
 SELECT workspace_id INTO workspace FROM pm_workspace.features WHERE id=project FOR SHARE;
 RETURN workspace;
END $$;
GRANT CREATE ON SCHEMA iam TO iam_metadata_locker;
ALTER FUNCTION iam.lock_project_scope(uuid) OWNER TO iam_metadata_locker;
REVOKE CREATE ON SCHEMA iam FROM iam_metadata_locker;
REVOKE ALL ON FUNCTION iam.lock_project_scope(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION iam.lock_project_scope(uuid) TO iam_provisioner;
COMMIT;
