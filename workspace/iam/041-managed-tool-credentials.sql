-- Reuse the existing encrypted credential store. Managed installation keys are
-- never model-provider keys or Project execution authority.
BEGIN;
ALTER TABLE pm_workspace.project_api_keys ADD COLUMN IF NOT EXISTS managed_tool text
 CHECK (managed_tool IN ('n8n','openproject','outline'));
CREATE UNIQUE INDEX IF NOT EXISTS managed_tool_credential ON pm_workspace.project_api_keys(managed_tool)
 WHERE managed_tool IS NOT NULL AND deleted_at IS NULL;
GRANT SELECT,INSERT,UPDATE ON pm_workspace.project_api_keys TO iam_provisioner;
DROP POLICY IF EXISTS installation_tool_keys ON pm_workspace.project_api_keys;
CREATE POLICY installation_tool_keys ON pm_workspace.project_api_keys TO iam_provisioner
 USING (project IS NULL AND managed_tool IS NOT NULL)
 WITH CHECK (project IS NULL AND managed_tool IS NOT NULL);
COMMIT;
