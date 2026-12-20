BEGIN;
-- Apply project-api-keys.sql first. Credentials remain project scoped even if a
-- caller reaches SQL without the HTTP permission check.
GRANT SELECT,INSERT,UPDATE ON pm_workspace.project_api_keys TO iam_application;
ALTER TABLE pm_workspace.project_api_keys ENABLE ROW LEVEL SECURITY;
ALTER TABLE pm_workspace.project_api_keys FORCE ROW LEVEL SECURITY;
CREATE POLICY iam_keys_read ON pm_workspace.project_api_keys FOR SELECT TO iam_application
 USING(iam.scoped_project_access(project,false));
CREATE POLICY iam_keys_insert ON pm_workspace.project_api_keys FOR INSERT TO iam_application
 WITH CHECK(iam.scoped_project_access(project,true) AND current_setting('iam.operation',true)='project.configure');
CREATE POLICY iam_keys_update ON pm_workspace.project_api_keys FOR UPDATE TO iam_application
 USING(iam.scoped_project_access(project,true) AND current_setting('iam.operation',true)='project.configure')
 WITH CHECK(iam.scoped_project_access(project,true) AND current_setting('iam.operation',true)='project.configure');
DO $$ BEGIN
 IF to_regprocedure('iam.normal_operation_allowed()') IS NOT NULL THEN
  CREATE POLICY iam_keys_maintenance ON pm_workspace.project_api_keys AS RESTRICTIVE TO iam_application
   USING(iam.normal_operation_allowed()) WITH CHECK(iam.normal_operation_allowed());
 END IF;
END $$;
-- Legacy service identity is used by the existing broker, not browser sessions
-- in managed mode. It must still supply a project in every key-store query.
CREATE POLICY service_keys ON pm_workspace.project_api_keys TO autopm_p3_reviewer USING(true) WITH CHECK(true);
COMMIT;
