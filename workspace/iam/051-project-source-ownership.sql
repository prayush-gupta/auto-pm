BEGIN;
ALTER TABLE pm_planning.operations ADD COLUMN IF NOT EXISTS source_project_id uuid REFERENCES pm_workspace.projects(id);
DO $$ BEGIN
 IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname='operations_source_project_scope' AND conrelid='pm_planning.operations'::regclass) THEN
  ALTER TABLE pm_planning.operations ADD CONSTRAINT operations_source_project_scope
   CHECK (source_project_id IS NULL OR (kind='source_intake' AND project_id IS NULL));
 END IF;
END $$;
CREATE INDEX IF NOT EXISTS operations_source_project ON pm_planning.operations(source_project_id) WHERE source_project_id IS NOT NULL;

-- Adopt already-shared rows without moving originals or rebuilding indexes.
-- The old partition now records only where the retained bytes/index reside.
UPDATE pm_planning.operations o
 SET source_project_id=f.parent_project_id,project_id=NULL,
  result_ref=(o.result_ref-'shared')||jsonb_build_object('storageId',f.id,'storageName',f.name)
 FROM pm_workspace.features f
 WHERE o.project_id=f.id AND f.parent_project_id IS NOT NULL AND o.kind='source_intake'
  AND o.result_ref->'shared'='true'::jsonb;

GRANT USAGE ON SCHEMA pm_planning TO iam_provisioner;
GRANT EXECUTE ON FUNCTION iam.scoped_project_access(uuid,boolean) TO iam_provisioner;
GRANT SELECT,INSERT,UPDATE ON pm_planning.operations TO iam_provisioner;
DROP POLICY IF EXISTS project_source_control ON pm_planning.operations;
CREATE POLICY project_source_control ON pm_planning.operations TO iam_provisioner
 USING(kind='source_intake' AND source_project_id IS NOT NULL)
 WITH CHECK(kind='source_intake' AND source_project_id IS NOT NULL);

DROP POLICY IF EXISTS project_source_feature_read ON pm_planning.operations;
CREATE POLICY project_source_feature_read ON pm_planning.operations FOR SELECT TO iam_application,iam_worker
 USING(kind='source_intake' AND source_project_id IS NOT NULL AND EXISTS (
  SELECT 1 FROM pm_workspace.features f JOIN pm_workspace.projects p ON p.id=f.parent_project_id AND p.workspace_id=f.workspace_id
  WHERE f.parent_project_id=operations.source_project_id
   AND f.id::text=current_setting('iam.project_id',true)
   AND f.content->'archived' IS DISTINCT FROM 'true'::jsonb AND p.archived_at IS NULL
   AND iam.scoped_project_access(f.id,false)
 ));
COMMIT;
