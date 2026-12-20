BEGIN;
-- Shared guidance contains no credentials. Application/worker reads still need
-- a visible child Feature in the same Workspace, using the existing Feature RLS.
GRANT SELECT(id,workspace_id,name,guidance,tracker_project_id,archived_at) ON pm_workspace.projects TO iam_application,iam_worker;
GRANT SELECT(workspace_id,guidance) ON pm_workspace.workspace_guidance TO iam_application,iam_worker;
ALTER TABLE pm_workspace.projects ENABLE ROW LEVEL SECURITY;
ALTER TABLE pm_workspace.projects FORCE ROW LEVEL SECURITY;
CREATE POLICY project_context_control ON pm_workspace.projects TO iam_provisioner
 USING(true) WITH CHECK(true);
CREATE POLICY project_context_creator ON pm_workspace.projects FOR SELECT TO iam_project_creator
 USING(true);
CREATE POLICY project_context_feature_read ON pm_workspace.projects FOR SELECT TO iam_application,iam_worker
 USING(EXISTS(SELECT 1 FROM pm_workspace.features f
  WHERE f.parent_project_id=projects.id AND f.workspace_id=projects.workspace_id));
ALTER TABLE pm_workspace.workspace_guidance ENABLE ROW LEVEL SECURITY;
ALTER TABLE pm_workspace.workspace_guidance FORCE ROW LEVEL SECURITY;
CREATE POLICY workspace_guidance_control ON pm_workspace.workspace_guidance TO iam_provisioner
 USING(true) WITH CHECK(true);
CREATE POLICY workspace_guidance_feature_read ON pm_workspace.workspace_guidance FOR SELECT TO iam_application,iam_worker
 USING(EXISTS(SELECT 1 FROM pm_workspace.features f WHERE f.workspace_id=workspace_guidance.workspace_id));
GRANT SELECT ON pm_workspace.project_repositories TO iam_application,iam_worker;
ALTER TABLE pm_workspace.project_repositories ENABLE ROW LEVEL SECURITY;
ALTER TABLE pm_workspace.project_repositories FORCE ROW LEVEL SECURITY;
CREATE POLICY project_repositories_control ON pm_workspace.project_repositories TO iam_provisioner
 USING(true) WITH CHECK(true);
CREATE POLICY project_repositories_feature_read ON pm_workspace.project_repositories FOR SELECT TO iam_application,iam_worker
 USING(EXISTS(SELECT 1 FROM pm_workspace.features f WHERE f.parent_project_id=project_repositories.project));
-- The existing Workspace background/gateway pool uses the reviewer login.
-- It resolves a destination or guidance through visible delivery rows and reads
-- the selected connection binding for authenticated internal operations.
DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='autopm_p3_reviewer') THEN
  GRANT SELECT(id,workspace_id,name,guidance,tracker_project_id,archived_at) ON pm_workspace.projects TO autopm_p3_reviewer;
  GRANT SELECT(workspace_id,guidance) ON pm_workspace.workspace_guidance TO autopm_p3_reviewer;
  GRANT SELECT ON pm_workspace.project_connections TO autopm_p3_reviewer;
  CREATE POLICY project_service_feature_read ON pm_workspace.projects FOR SELECT TO autopm_p3_reviewer
   USING(EXISTS(SELECT 1 FROM pm_workspace.features f WHERE f.parent_project_id=projects.id AND f.workspace_id=projects.workspace_id));
  CREATE POLICY workspace_guidance_service_read ON pm_workspace.workspace_guidance FOR SELECT TO autopm_p3_reviewer
   USING(EXISTS(SELECT 1 FROM pm_workspace.features f WHERE f.workspace_id=workspace_guidance.workspace_id));
  CREATE POLICY project_connection_service_read ON pm_workspace.project_connections FOR SELECT TO autopm_p3_reviewer
   USING(EXISTS(SELECT 1 FROM pm_workspace.features f WHERE f.parent_project_id=project_connections.project));
 END IF;
END $$;
COMMIT;
