-- Only a live scoped approval decision may record a retained design manifest.
BEGIN;
CREATE OR REPLACE FUNCTION iam.design_approval_actor(candidate text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT EXISTS(SELECT 1 FROM pm_workspace.users u
   WHERE u.identity_id::text=current_setting('iam.actor_id',true)
     AND u.login=candidate AND u.enabled AND u.lifecycle='active')
$$;
REVOKE ALL ON FUNCTION iam.design_approval_actor(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION iam.design_approval_actor(text) TO iam_application;
DROP POLICY IF EXISTS iam_design_approval ON pm_live.artifact_approvals;
CREATE POLICY iam_design_approval ON pm_live.artifact_approvals
 FOR INSERT TO iam_application WITH CHECK (
 current_setting('iam.operation',true)='approval.decide'
 AND iam.scoped_project_access(project_id,true)
 AND iam.design_approval_actor(actor)
 AND version=1 AND decision='approved'
 AND id ~ '^design:[0-9a-f]{64}$'
 AND command_id='design-approval:'||substr(id,8)
 AND EXISTS (SELECT 1 FROM pm_live.artifacts a
   WHERE a.project_id=artifact_approvals.project_id AND a.id=artifact_approvals.id
     AND a.version=1 AND a.activity_id='ux-delivery'
     AND a.content_hash=substr(artifact_approvals.id,8))
);
COMMIT;
