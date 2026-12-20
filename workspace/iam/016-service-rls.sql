BEGIN;
GRANT SELECT ON iam.execution_authorizations,iam.agent_policies,iam.service_grants,iam.revocations TO iam_authority;
CREATE POLICY iam_service_grant_authority ON iam.service_grants FOR SELECT TO iam_authority USING(true);
CREATE POLICY iam_execution_authority_read ON iam.execution_authorizations FOR SELECT TO iam_authority USING(true);
CREATE POLICY iam_policy_authority_read ON iam.agent_policies FOR SELECT TO iam_authority USING(true);
CREATE POLICY iam_revocation_authority_read ON iam.revocations FOR SELECT TO iam_authority USING(true);
CREATE FUNCTION iam.service_context_valid(project uuid,workspace uuid,operation text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT iam.normal_operation_allowed() AND EXISTS(
 SELECT 1 FROM iam.execution_authorizations e
 JOIN iam.service_grants g ON g.id=e.service_grant_id AND g.service_id=e.user_id
 JOIN pm_workspace.users u ON u.identity_id=e.user_id AND e.service_id=e.user_id
 JOIN iam.agent_policies p ON p.id=e.policy_id AND p.service_id=e.service_id
 WHERE e.id::text=current_setting('iam.execution_id',true) AND e.user_id::text=current_setting('iam.actor_id',true)
 AND u.identity_type IN ('service','agent') AND u.lifecycle='active' AND NOT u.protected_recovery
 AND e.workspace_id=workspace AND e.project_id=project AND g.workspace_id=workspace AND g.project_id=project
 AND p.workspace_id=workspace AND p.project_id=project AND p.enabled AND p.version=e.policy_version
 AND e.authorization_version=u.authorization_version AND e.service_grant_version=g.version
 AND e.revoked_at IS NULL AND g.revoked_at IS NULL AND e.expires_at>statement_timestamp() AND g.expires_at>statement_timestamp()
 AND e.session_id IS NULL AND e.actions ? operation AND e.agent_actions ? operation AND e.project_actions ? operation
 AND e.integration_actions ? operation AND g.actions ? operation AND p.actions ? operation
 AND e.resources ? current_setting('iam.resource_id',true) AND g.resources ? current_setting('iam.resource_id',true)
 AND NOT EXISTS(SELECT 1 FROM iam.revocations r WHERE r.execution_id=e.id))
$$;
GRANT CREATE ON SCHEMA iam TO iam_authority;
ALTER FUNCTION iam.service_context_valid(uuid,uuid,text) OWNER TO iam_authority;
REVOKE CREATE ON SCHEMA iam FROM iam_authority;
REVOKE ALL ON FUNCTION iam.service_context_valid(uuid,uuid,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION iam.service_context_valid(uuid,uuid,text) TO iam_authority;
CREATE OR REPLACE FUNCTION iam.project_access(project uuid,workspace uuid,write_access boolean) RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE actor text:=current_setting('iam.actor_id',true);
 operation text:=coalesce(nullif(current_setting('iam.operation',true),''),CASE WHEN write_access THEN 'project.configure' ELSE 'content.view' END);
 rule text;grant_code text;assignment record;resource iam.resource_responsibilities;independent boolean;
BEGIN
 IF workspace IS NULL OR current_setting('iam.workspace_id',true) IS DISTINCT FROM workspace::text OR current_setting('iam.project_id',true) IS DISTINCT FROM project::text THEN RETURN false; END IF;
 IF NOT (EXISTS(SELECT 1 FROM pm_workspace.users u JOIN iam.sessions s ON s.user_id=u.identity_id
 JOIN iam.provider_links p ON p.user_id=u.identity_id AND p.issuer=s.issuer AND p.subject=s.subject
 WHERE u.identity_id::text=actor AND u.lifecycle='active' AND NOT u.protected_recovery AND p.enabled
 AND s.id::text=current_setting('iam.session_id',true) AND s.revoked_at IS NULL AND s.expires_at>statement_timestamp()
 AND s.verified_at>statement_timestamp()-interval '60 seconds') OR iam.service_context_valid(project,workspace,operation)) THEN RETURN false; END IF;
 rule:=CASE operation
 WHEN 'users.invite' THEN 'ADDDDD'
 WHEN 'users.lifecycle' THEN 'ADDDDD'
 WHEN 'roles.platform.assign' THEN 'ADDDDD'
 WHEN 'workspaces.manage' THEN 'ADDDDD'
 WHEN 'integrations.manage' THEN 'ADDDDD'
 WHEN 'projects.create' THEN 'AADDDD'
 WHEN 'memberships.manage' THEN 'ALDDDD'
 WHEN 'capabilities.manage' THEN 'ALDDDD'
 WHEN 'ai.policy.configure' THEN 'ADDDDD'
 WHEN 'reconciliation.configure' THEN 'ADDDDD'
 WHEN 'workflows.manage' THEN 'CDDDDD'
 WHEN 'content.view' THEN 'PAAAAP'
 WHEN 'project.configure' THEN 'PADDDD'
 WHEN 'plans.edit' THEN 'PAODDD'
 WHEN 'requirements.generate' THEN 'PACDDD'
 WHEN 'requirements.edit' THEN 'PAODDD'
 WHEN 'documents.generate' THEN 'PAADDD'
 WHEN 'documents.edit' THEN 'PAODDD'
 WHEN 'artifacts.publish' THEN 'PACDDD'
 WHEN 'approval.submit' THEN 'PAADDD'
 WHEN 'approval.decide' THEN 'PCDRDD'
 WHEN 'reviews.view' THEN 'PAORDD'
 WHEN 'execution.summary' THEN 'PAAAAP'
 WHEN 'execution.output' THEN 'PAORDD'
 WHEN 'execution.functional.start' THEN 'PACDDD'
 WHEN 'development.execute' THEN 'PCCDDD'
 WHEN 'execution.control' THEN 'PAODDD'
 WHEN 'clarification.functional.answer' THEN 'PAODDD'
 WHEN 'clarification.review.answer' THEN 'PRORDD'
 WHEN 'qa.execute' THEN 'PACDDD'
 WHEN 'audit.view' THEN 'ADDDDA'
 WHEN 'audit.project.view' THEN 'AADDDA'
 WHEN 'review.history' THEN 'PAORDD'
 WHEN 'audit.project.export' THEN 'ACDDDA'
 WHEN 'audit.integrity.verify' THEN 'ADDDDA'
 WHEN 'audit.modify' THEN 'DDDDDD'
 WHEN 'recovery.modify' THEN 'DDDDDD'
 ELSE NULL END;
 IF rule IS NULL THEN RETURN false; END IF;
 SELECT * INTO resource FROM iam.resource_responsibilities r WHERE r.project_id=project
 AND r.kind=current_setting('iam.resource_kind',true) AND r.resource_id=current_setting('iam.resource_id',true);
 IF operation='approval.decide' THEN
  IF resource.resource_id IS NULL OR resource.version IS DISTINCT FROM current_setting('iam.resource_version',true)
   OR NOT actor::uuid=ANY(resource.reviewers) OR actor::uuid=resource.initiator_id OR actor::uuid=resource.submitter_id
   OR actor::uuid=resource.execution_identity_id OR actor::uuid=ANY(resource.authors) THEN RETURN false; END IF;
 END IF;
 IF operation='artifacts.publish' AND (resource.resource_id IS NULL OR resource.approved_version IS DISTINCT FROM resource.version) THEN RETURN false; END IF;
 FOR assignment IN SELECT a.* FROM iam.role_assignments a WHERE a.user_id::text=actor AND a.revoked_at IS NULL
 AND a.workspace_id=workspace AND (a.scope='workspace' OR a.scope='project' AND a.project_id=project)
 LOOP
  grant_code:=substr(rule,array_position(ARRAY['administrator','project_manager','contributor','approver','viewer','auditor'],assignment.role),1);
  IF grant_code IN ('A','L') THEN RETURN true; END IF;
  IF grant_code='C' AND EXISTS(SELECT 1 FROM iam.capability_grants c JOIN iam.role_assignments a ON a.id=c.assignment_id
   WHERE c.assignment_id=assignment.id AND c.capability=operation AND c.revoked_at IS NULL AND ((operation='requirements.generate' AND a.role IN ('contributor')) OR (operation='execution.functional.start' AND a.role IN ('contributor')) OR (operation='artifacts.publish' AND a.role IN ('contributor')) OR (operation='development.execute' AND a.role IN ('project_manager','contributor')) OR (operation='qa.execute' AND a.role IN ('contributor')) OR (operation='approval.decide' AND a.role IN ('project_manager')) OR (operation='audit.project.export' AND a.role IN ('project_manager')) OR (operation='workflows.manage' AND a.role IN ('administrator')))) THEN RETURN true; END IF;
  IF grant_code='O' AND resource.resource_id IS NOT NULL AND (resource.owner_id=actor::uuid OR actor::uuid=ANY(resource.assignees)) THEN RETURN true; END IF;
  IF grant_code='R' AND resource.resource_id IS NOT NULL AND actor::uuid=ANY(resource.reviewers) THEN RETURN true; END IF;
 END LOOP;
 RETURN false;
END $$;
COMMIT;
