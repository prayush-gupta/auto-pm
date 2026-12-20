BEGIN;
SET LOCAL lock_timeout='10s';
LOCK TABLE pm_workspace.features, pm_workspace.projects, pm_workspace.project_api_keys,
 pm_workspace.connection_profiles, pm_workspace.project_connections,
 iam.integration_connections, iam.integration_bindings IN SHARE ROW EXCLUSIVE MODE;

-- Only the encryption context may refer to a legacy feature. It confers no
-- ownership and must survive deletion of the originating feature.
ALTER TABLE pm_workspace.project_api_keys ADD COLUMN IF NOT EXISTS legacy_aad_feature_id uuid;
DO $$
BEGIN
 IF EXISTS (
  SELECT 1 FROM (
   SELECT project FROM pm_workspace.project_api_keys WHERE project IS NOT NULL AND managed_tool IS NULL
   UNION SELECT project FROM pm_workspace.connection_profiles
  ) k LEFT JOIN pm_workspace.features f ON f.id=k.project
  LEFT JOIN pm_workspace.projects p ON p.id=f.parent_project_id AND p.workspace_id=f.workspace_id
  WHERE p.id IS NULL
 ) THEN RAISE EXCEPTION 'A credential has no unambiguous parent project'; END IF;
 IF EXISTS (
  SELECT 1 FROM iam.integration_bindings b LEFT JOIN pm_workspace.features f ON f.id=b.feature_id
  WHERE f.parent_project_id IS DISTINCT FROM b.project_id
 ) THEN RAISE EXCEPTION 'An integration binding crosses project boundaries'; END IF;
 -- A project has one workflow profile. Never silently choose between different
 -- credentials, overwrite a project profile, or change any workflow path.
 IF EXISTS (
  SELECT 1 FROM (
   SELECT f.parent_project_id owner,c.workspace_path,c.feedback_path,c.snapshots_path,c.sealed
   FROM pm_workspace.connection_profiles c JOIN pm_workspace.features f ON f.id=c.project
   UNION
   SELECT project,workspace_path,feedback_path,snapshots_path,sealed FROM pm_workspace.project_connections
  ) profiles GROUP BY owner HAVING count(*)>1
 ) THEN RAISE EXCEPTION 'Conflicting workflow profiles require explicit reconciliation'; END IF;
END $$;

UPDATE pm_workspace.project_api_keys k
 SET parent_project_id=f.parent_project_id, project=NULL,
     legacy_aad_feature_id=CASE WHEN k.sealed IS NOT NULL THEN k.project END
 FROM pm_workspace.features f WHERE k.project=f.id AND k.managed_tool IS NULL;

-- Integration secrets are already sealed with the parent and connection IDs.
-- Keep every binding row, including its feature-specific resource choices.
UPDATE iam.integration_connections c SET config=jsonb_set(c.config,'{projectResources}',
 COALESCE((SELECT CASE WHEN count(DISTINCT b.resources)=1 THEN (jsonb_agg(b.resources)->0) END
           FROM iam.integration_bindings b WHERE b.connection_id=c.id AND b.project_id=c.project_id),'{}'::jsonb))
 WHERE c.project_id IS NOT NULL AND NOT (c.config ? 'projectResources');

INSERT INTO pm_workspace.project_connections(project,workspace_path,feedback_path,snapshots_path,sealed)
 SELECT DISTINCT f.parent_project_id,c.workspace_path,c.feedback_path,c.snapshots_path,c.sealed
 FROM pm_workspace.connection_profiles c JOIN pm_workspace.features f ON f.id=c.project
 ON CONFLICT(project) DO NOTHING;
DELETE FROM pm_workspace.connection_profiles c USING pm_workspace.features f,pm_workspace.project_connections p
 WHERE c.project=f.id AND p.project=f.parent_project_id AND p.workspace_path=c.workspace_path
 AND p.feedback_path=c.feedback_path AND p.snapshots_path=c.snapshots_path AND p.sealed=c.sealed;
DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM pm_workspace.connection_profiles) THEN RAISE EXCEPTION 'Incomplete workflow profile migration'; END IF;
END $$;
ALTER TABLE pm_workspace.project_api_keys DROP CONSTRAINT IF EXISTS legacy_aad_requires_parent;
ALTER TABLE pm_workspace.project_api_keys ADD CONSTRAINT legacy_aad_requires_parent
 CHECK(legacy_aad_feature_id IS NULL OR (parent_project_id IS NOT NULL AND sealed IS NOT NULL));
GRANT SELECT(legacy_aad_feature_id) ON pm_workspace.project_api_keys TO autopm_model_broker;
COMMIT;
