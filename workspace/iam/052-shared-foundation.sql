BEGIN;
ALTER TABLE pm_workspace.features
 ADD CONSTRAINT features_id_parent_unique UNIQUE (id,parent_project_id);
ALTER TABLE pm_workspace.projects
 ADD COLUMN shared_foundation_feature_id uuid,
 ADD COLUMN shared_foundation_revision bigint NOT NULL DEFAULT 0 CHECK (shared_foundation_revision>=0),
 ADD CONSTRAINT shared_foundation_exact_parent
 FOREIGN KEY (shared_foundation_feature_id,id) REFERENCES pm_workspace.features(id,parent_project_id);

ALTER TABLE pm_workspace.hierarchy_create_receipts DROP CONSTRAINT hierarchy_create_receipts_kind_check;
ALTER TABLE pm_workspace.hierarchy_create_receipts ADD CONSTRAINT hierarchy_create_receipts_kind_check
 CHECK (kind IN ('project','feature','shared-foundation'));

GRANT EXECUTE ON FUNCTION iam.project_access(uuid,uuid,boolean) TO iam_provisioner;

-- Read only the evidence fields needed by the consumer predicate. The scoped
-- consumer must be readable to the caller. Producer content and grants stay private.
CREATE FUNCTION iam.shared_foundation_evidence(consumer uuid)
RETURNS TABLE(project_id uuid,producer_id uuid,binding_revision text,active boolean,
 producer_consuming boolean,producer_branch text,producer_repository text,manifest jsonb,execution jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT p.id,f.id,p.shared_foundation_revision::text,
  p.archived_at IS NULL AND c.content->'archived' IS DISTINCT FROM 'true'::jsonb
   AND f.content->'archived' IS DISTINCT FROM 'true'::jsonb,
  COALESCE(f.content->'bootstrap'->'useSharedFoundation'='true'::jsonb,false),
  COALESCE(f.content->'settings'->>'baseBranch','main'),
  f.content->'settings'->>'repositoryId',
  f.content->'bootstrap'->'manifest',
  CASE WHEN f.content->'foundationExecution' IS NULL THEN NULL ELSE (
   SELECT jsonb_object_agg(key,value)
   FROM jsonb_each(f.content->'foundationExecution')
   WHERE key IN ('root','repositoryId','state','epoch','runnerEpoch','authorityHeld','configurationBlocker',
    'coverage','graphRevision','nodes','approvals','validations','invalidations','waivers','retainedCommitLimit','drift')
  ) || jsonb_build_object('migration',jsonb_build_object('state',f.content->'foundationExecution'->'migration'->>'state'))
    || jsonb_build_object('currentIntegrationApprovals',COALESCE((
     SELECT jsonb_object_agg(n->>'id',jsonb_build_object('wp',g->>'wp','sha',g->>'head_sha'))
     FROM jsonb_array_elements(f.content->'foundationExecution'->'nodes') n
     CROSS JOIN LATERAL (SELECT f.content->'approvals'->(n->'integration'->>'approval') AS g) gate
     WHERE n->>'kind'='foundation' AND g->>'status'='approved' AND g->>'gate'='gate2'
    ),'{}'::jsonb))
    || jsonb_build_object('repositoryOwned',EXISTS(SELECT 1 FROM pm_workspace.project_repositories r
      WHERE r.project=p.id AND r.repository_id=f.content->'foundationExecution'->>'repositoryId'))
  END
 FROM pm_workspace.features c
 JOIN pm_workspace.projects p ON p.id=c.parent_project_id AND p.workspace_id=c.workspace_id
 LEFT JOIN pm_workspace.features f ON f.id=p.shared_foundation_feature_id AND f.parent_project_id=p.id
 WHERE c.id=consumer AND (session_user='autopm_p3_reviewer' OR iam.project_access(c.id,c.workspace_id,false));
$$;
GRANT CREATE ON SCHEMA iam TO iam_provisioner;
ALTER FUNCTION iam.shared_foundation_evidence(uuid) OWNER TO iam_provisioner;
REVOKE CREATE ON SCHEMA iam FROM iam_provisioner;
REVOKE ALL ON FUNCTION iam.shared_foundation_evidence(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION iam.shared_foundation_evidence(uuid) TO iam_application,iam_worker;
DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='autopm_p3_reviewer') THEN
  GRANT EXECUTE ON FUNCTION iam.shared_foundation_evidence(uuid) TO autopm_p3_reviewer;
 END IF;
END $$;
COMMIT;
