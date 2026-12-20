BEGIN;
-- Existing feature and platform keys retain their original scope and encryption context.
ALTER TABLE pm_workspace.project_api_keys ADD COLUMN IF NOT EXISTS parent_project_id uuid REFERENCES pm_workspace.projects(id) ON DELETE CASCADE;
ALTER TABLE pm_workspace.project_api_keys DROP CONSTRAINT IF EXISTS model_key_owner;
ALTER TABLE pm_workspace.project_api_keys ADD CONSTRAINT model_key_owner CHECK
 (parent_project_id IS NULL OR (project IS NULL AND managed_tool IS NULL));
CREATE INDEX IF NOT EXISTS parent_model_keys ON pm_workspace.project_api_keys(parent_project_id) WHERE parent_project_id IS NOT NULL;
GRANT SELECT(parent_project_id) ON pm_workspace.project_api_keys TO iam_authority;
GRANT SELECT(parent_project_id) ON pm_workspace.features TO autopm_model_broker;
ALTER POLICY authority_platform_key_read ON pm_workspace.project_api_keys USING(project IS NULL AND parent_project_id IS NULL);
ALTER POLICY iam_platform_keys_read ON pm_workspace.project_api_keys USING(project IS NULL AND parent_project_id IS NULL AND iam.platform_key_access(false));
ALTER POLICY iam_platform_keys_insert ON pm_workspace.project_api_keys WITH CHECK(project IS NULL AND parent_project_id IS NULL AND iam.platform_key_access(true));
ALTER POLICY iam_platform_keys_update ON pm_workspace.project_api_keys
 USING(project IS NULL AND parent_project_id IS NULL AND iam.platform_key_access(true))
 WITH CHECK(project IS NULL AND parent_project_id IS NULL AND iam.platform_key_access(true));
DROP POLICY IF EXISTS parent_key_management ON pm_workspace.project_api_keys;
CREATE POLICY parent_key_management ON pm_workspace.project_api_keys TO iam_provisioner
 USING(parent_project_id IS NOT NULL) WITH CHECK(parent_project_id IS NOT NULL);
DROP POLICY IF EXISTS parent_key_read ON pm_workspace.project_api_keys;
CREATE POLICY parent_key_read ON pm_workspace.project_api_keys FOR SELECT TO iam_application
 USING(parent_project_id IS NOT NULL AND EXISTS(
 SELECT 1 FROM pm_workspace.features f WHERE f.parent_project_id=project_api_keys.parent_project_id
 AND f.id=nullif(current_setting('iam.project_id',true),'')::uuid AND iam.scoped_project_access(f.id,false)));
DROP POLICY IF EXISTS iam_keys_insert ON pm_workspace.project_api_keys;
DROP POLICY IF EXISTS iam_keys_update ON pm_workspace.project_api_keys;
COMMIT;
