BEGIN;
-- Planning decisions append their audit entry in the same transaction. The
-- original all-denied INSERT policy prevented authorized adoption commits.
-- Reading an actor's own login uses the existing iam_identity_self RLS policy.
GRANT SELECT(login) ON pm_workspace.users TO iam_application,iam_worker;
DO $guard$ BEGIN IF to_regclass('pm_planning.audit_log') IS NOT NULL THEN
 CREATE POLICY iam_scoped_append ON pm_planning.audit_log FOR INSERT TO iam_application,iam_worker
 WITH CHECK (
  project_id IS NOT NULL AND operation_id IS NOT NULL
  AND iam.scoped_project_access(project_id,true)
  AND current_setting('iam.operation',true) IN (
   'project.configure','plans.edit','requirements.generate','requirements.edit',
   'artifacts.edit','artifacts.publish','approval.decide','execution.functional.start',
   'development.execute','execution.control','clarification.functional.answer',
   'clarification.review.answer','qa.execute','workflows.manage','integrations.manage'
  )
  AND EXISTS(SELECT 1 FROM pm_planning.operations operation
   WHERE operation.id=audit_log.operation_id AND operation.project_id=audit_log.project_id)
  AND actor_kind='user'
  AND EXISTS(SELECT 1 FROM pm_workspace.users actor
   WHERE actor.identity_id::text=current_setting('iam.actor_id',true) AND actor.login=audit_log.actor_id)
 );
 -- The existing deny policies for UPDATE/DELETE remain unchanged. This grants
 -- no audit.modify capability and does not alter the IAM security-audit chain.
END IF; END $guard$;
COMMIT;
