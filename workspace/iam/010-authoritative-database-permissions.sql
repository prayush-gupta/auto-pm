BEGIN;
CREATE OR REPLACE FUNCTION iam.project_access(project uuid,workspace uuid,write_access boolean) RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE actor text:=current_setting('iam.actor_id',true);
 operation text:=coalesce(nullif(current_setting('iam.operation',true),''),CASE WHEN write_access THEN 'project.configure' ELSE 'content.view' END);
 rule text;grant_code text;assignment record;resource iam.resource_responsibilities;independent boolean;
BEGIN
 IF workspace IS NULL OR current_setting('iam.workspace_id',true) IS DISTINCT FROM workspace::text OR current_setting('iam.project_id',true) IS DISTINCT FROM project::text THEN RETURN false; END IF;
 IF NOT EXISTS(SELECT 1 FROM pm_workspace.users u JOIN iam.sessions s ON s.user_id=u.identity_id
 JOIN iam.provider_links p ON p.user_id=u.identity_id AND p.issuer=s.issuer AND p.subject=s.subject
 WHERE u.identity_id::text=actor AND u.lifecycle='active' AND NOT u.protected_recovery AND p.enabled
 AND s.id::text=current_setting('iam.session_id',true) AND s.revoked_at IS NULL AND s.expires_at>statement_timestamp()
 AND s.verified_at>statement_timestamp()-interval '60 seconds') THEN RETURN false; END IF;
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
DO $$ DECLARE t record; BEGIN
 FOR t IN SELECT tablename FROM pg_tables WHERE schemaname='iam' LOOP
  EXECUTE format('ALTER TABLE iam.%I ENABLE ROW LEVEL SECURITY',t.tablename);
  EXECUTE format('ALTER TABLE iam.%I FORCE ROW LEVEL SECURITY',t.tablename);
  EXECUTE format('CREATE POLICY iam_control ON iam.%I TO iam_provisioner USING(true) WITH CHECK(true)',t.tablename);
 END LOOP;
END $$;
CREATE POLICY iam_session_self ON iam.sessions FOR SELECT TO iam_application,iam_worker USING(user_id::text=current_setting('iam.actor_id',true));
CREATE POLICY iam_link_self ON iam.provider_links FOR SELECT TO iam_application,iam_worker USING(user_id::text=current_setting('iam.actor_id',true));
CREATE POLICY iam_assignment_self ON iam.role_assignments FOR SELECT TO iam_application,iam_worker USING(user_id::text=current_setting('iam.actor_id',true));
CREATE POLICY iam_capability_self ON iam.capability_grants FOR SELECT TO iam_application,iam_worker USING(EXISTS(SELECT 1 FROM iam.role_assignments a WHERE a.id=assignment_id AND a.user_id::text=current_setting('iam.actor_id',true)));
CREATE POLICY iam_audit_append ON iam.audit_events FOR INSERT TO iam_audit_writer WITH CHECK(true);
CREATE POLICY iam_audit_chain_read ON iam.audit_events FOR SELECT TO iam_audit_writer USING(true);
GRANT USAGE ON ALL SEQUENCES IN SCHEMA pm_workspace TO iam_application,iam_worker;
DO $$ DECLARE n text; BEGIN FOREACH n IN ARRAY ARRAY['journey','pm_live','pm_planning','pm_proposal'] LOOP
 IF EXISTS(SELECT 1 FROM pg_namespace WHERE nspname=n) THEN EXECUTE format('GRANT USAGE ON ALL SEQUENCES IN SCHEMA %I TO iam_application,iam_worker',n); END IF;
END LOOP; END $$;
COMMIT;
