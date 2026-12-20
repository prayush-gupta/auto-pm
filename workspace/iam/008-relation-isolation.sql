-- Generated from the explicit 105-relation classification; never applied to production by tests.
BEGIN;
CREATE OR REPLACE FUNCTION iam.scoped_project_access(project uuid,write_access boolean) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT EXISTS(SELECT 1 FROM pm_workspace.features p WHERE p.id=project AND iam.project_access(p.id,p.workspace_id,write_access));
$$;
REVOKE ALL ON FUNCTION iam.scoped_project_access(uuid,boolean) FROM PUBLIC;
CREATE OR REPLACE FUNCTION iam.tracker_access(tracker bigint,write_access boolean) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT EXISTS(SELECT 1 FROM iam.tracker_project_links l WHERE l.tracker_project_id=tracker
 AND l.project_id::text=current_setting('iam.project_id',true) AND iam.scoped_project_access(l.project_id,write_access));
$$;
REVOKE ALL ON FUNCTION iam.tracker_access(bigint,boolean) FROM PUBLIC;
DO $guard$ BEGIN IF to_regclass('journey.document_plans') IS NOT NULL THEN
 ALTER TABLE journey.document_plans ENABLE ROW LEVEL SECURITY;
 ALTER TABLE journey.document_plans FORCE ROW LEVEL SECURITY;
 CREATE POLICY iam_scoped_read ON journey.document_plans FOR SELECT USING(iam.tracker_access(project_id,false));
 CREATE POLICY iam_scoped_insert ON journey.document_plans FOR INSERT WITH CHECK(iam.tracker_access(project_id,true));
 CREATE POLICY iam_scoped_update ON journey.document_plans FOR UPDATE USING(iam.tracker_access(project_id,true)) WITH CHECK(iam.tracker_access(project_id,true));
 CREATE POLICY iam_scoped_delete ON journey.document_plans FOR DELETE USING(iam.tracker_access(project_id,true));
 END IF; END $guard$;
DO $guard$ BEGIN IF to_regclass('journey.ideas') IS NOT NULL THEN
 ALTER TABLE journey.ideas ENABLE ROW LEVEL SECURITY;
 ALTER TABLE journey.ideas FORCE ROW LEVEL SECURITY;
 CREATE POLICY iam_scoped_read ON journey.ideas FOR SELECT USING(iam.tracker_access(project_id,false));
 CREATE POLICY iam_scoped_insert ON journey.ideas FOR INSERT WITH CHECK(iam.tracker_access(project_id,true));
 CREATE POLICY iam_scoped_update ON journey.ideas FOR UPDATE USING(iam.tracker_access(project_id,true)) WITH CHECK(iam.tracker_access(project_id,true));
 CREATE POLICY iam_scoped_delete ON journey.ideas FOR DELETE USING(iam.tracker_access(project_id,true));
 END IF; END $guard$;
DO $guard$ BEGIN IF to_regclass('journey.outline_bindings') IS NOT NULL THEN
 ALTER TABLE journey.outline_bindings ENABLE ROW LEVEL SECURITY;
 ALTER TABLE journey.outline_bindings FORCE ROW LEVEL SECURITY;
 CREATE POLICY iam_scoped_read ON journey.outline_bindings FOR SELECT USING(iam.tracker_access(project_id,false));
 CREATE POLICY iam_scoped_insert ON journey.outline_bindings FOR INSERT WITH CHECK(iam.tracker_access(project_id,true));
 CREATE POLICY iam_scoped_update ON journey.outline_bindings FOR UPDATE USING(iam.tracker_access(project_id,true)) WITH CHECK(iam.tracker_access(project_id,true));
 CREATE POLICY iam_scoped_delete ON journey.outline_bindings FOR DELETE USING(iam.tracker_access(project_id,true));
 END IF; END $guard$;
DO $guard$ BEGIN IF to_regclass('journey.outline_users') IS NOT NULL THEN
 ALTER TABLE journey.outline_users ENABLE ROW LEVEL SECURITY;
 ALTER TABLE journey.outline_users FORCE ROW LEVEL SECURITY;
 CREATE POLICY iam_scoped_read ON journey.outline_users FOR SELECT USING(iam.tracker_access(project_id,false));
 CREATE POLICY iam_scoped_insert ON journey.outline_users FOR INSERT WITH CHECK(iam.tracker_access(project_id,true));
 CREATE POLICY iam_scoped_update ON journey.outline_users FOR UPDATE USING(iam.tracker_access(project_id,true)) WITH CHECK(iam.tracker_access(project_id,true));
 CREATE POLICY iam_scoped_delete ON journey.outline_users FOR DELETE USING(iam.tracker_access(project_id,true));
 END IF; END $guard$;
DO $guard$ BEGIN IF to_regclass('journey.outline_versions') IS NOT NULL THEN
 ALTER TABLE journey.outline_versions ENABLE ROW LEVEL SECURITY;
 ALTER TABLE journey.outline_versions FORCE ROW LEVEL SECURITY;
 CREATE POLICY iam_scoped_read ON journey.outline_versions FOR SELECT USING(iam.tracker_access(project_id,false));
 CREATE POLICY iam_scoped_insert ON journey.outline_versions FOR INSERT WITH CHECK(false);
 CREATE POLICY iam_scoped_update ON journey.outline_versions FOR UPDATE USING(false) WITH CHECK(false);
 CREATE POLICY iam_scoped_delete ON journey.outline_versions FOR DELETE USING(false);
 END IF; END $guard$;
DO $guard$ BEGIN IF to_regclass('journey.pages') IS NOT NULL THEN
 ALTER TABLE journey.pages ENABLE ROW LEVEL SECURITY;
 ALTER TABLE journey.pages FORCE ROW LEVEL SECURITY;
 CREATE POLICY iam_scoped_read ON journey.pages FOR SELECT USING(iam.tracker_access(project_id,false));
 CREATE POLICY iam_scoped_insert ON journey.pages FOR INSERT WITH CHECK(iam.tracker_access(project_id,true));
 CREATE POLICY iam_scoped_update ON journey.pages FOR UPDATE USING(iam.tracker_access(project_id,true)) WITH CHECK(iam.tracker_access(project_id,true));
 CREATE POLICY iam_scoped_delete ON journey.pages FOR DELETE USING(iam.tracker_access(project_id,true));
 END IF; END $guard$;
DO $guard$ BEGIN IF to_regclass('journey.processed_events') IS NOT NULL THEN
 ALTER TABLE journey.processed_events ENABLE ROW LEVEL SECURITY;
 ALTER TABLE journey.processed_events FORCE ROW LEVEL SECURITY;
 CREATE POLICY iam_scoped_read ON journey.processed_events FOR SELECT USING(iam.tracker_access(project_id,false));
 CREATE POLICY iam_scoped_insert ON journey.processed_events FOR INSERT WITH CHECK(iam.tracker_access(project_id,true));
 CREATE POLICY iam_scoped_update ON journey.processed_events FOR UPDATE USING(iam.tracker_access(project_id,true)) WITH CHECK(iam.tracker_access(project_id,true));
 CREATE POLICY iam_scoped_delete ON journey.processed_events FOR DELETE USING(iam.tracker_access(project_id,true));
 END IF; END $guard$;
DO $guard$ BEGIN IF to_regclass('journey.project_actors') IS NOT NULL THEN
 ALTER TABLE journey.project_actors ENABLE ROW LEVEL SECURITY;
 ALTER TABLE journey.project_actors FORCE ROW LEVEL SECURITY;
 CREATE POLICY iam_scoped_read ON journey.project_actors FOR SELECT USING(iam.tracker_access(project_id,false));
 CREATE POLICY iam_scoped_insert ON journey.project_actors FOR INSERT WITH CHECK(iam.tracker_access(project_id,true));
 CREATE POLICY iam_scoped_update ON journey.project_actors FOR UPDATE USING(iam.tracker_access(project_id,true)) WITH CHECK(iam.tracker_access(project_id,true));
 CREATE POLICY iam_scoped_delete ON journey.project_actors FOR DELETE USING(iam.tracker_access(project_id,true));
 END IF; END $guard$;
DO $guard$ BEGIN IF to_regclass('journey.project_config') IS NOT NULL THEN
 ALTER TABLE journey.project_config ENABLE ROW LEVEL SECURITY;
 ALTER TABLE journey.project_config FORCE ROW LEVEL SECURITY;
 CREATE POLICY iam_scoped_read ON journey.project_config FOR SELECT USING(iam.tracker_access(project_id,false));
 CREATE POLICY iam_scoped_insert ON journey.project_config FOR INSERT WITH CHECK(iam.tracker_access(project_id,true));
 CREATE POLICY iam_scoped_update ON journey.project_config FOR UPDATE USING(iam.tracker_access(project_id,true)) WITH CHECK(iam.tracker_access(project_id,true));
 CREATE POLICY iam_scoped_delete ON journey.project_config FOR DELETE USING(iam.tracker_access(project_id,true));
 END IF; END $guard$;
DO $guard$ BEGIN IF to_regclass('journey.review_queue') IS NOT NULL THEN ALTER VIEW journey.review_queue SET (security_invoker=true,security_barrier=true); END IF; END $guard$;
DO $guard$ BEGIN IF to_regclass('journey.state_transitions') IS NOT NULL THEN
 ALTER TABLE journey.state_transitions ENABLE ROW LEVEL SECURITY;
 ALTER TABLE journey.state_transitions FORCE ROW LEVEL SECURITY;
 CREATE POLICY iam_scoped_read ON journey.state_transitions FOR SELECT USING(false);
 CREATE POLICY iam_scoped_insert ON journey.state_transitions FOR INSERT WITH CHECK(false);
 CREATE POLICY iam_scoped_update ON journey.state_transitions FOR UPDATE USING(false) WITH CHECK(false);
 CREATE POLICY iam_scoped_delete ON journey.state_transitions FOR DELETE USING(false);
 END IF; END $guard$;
DO $guard$ BEGIN IF to_regclass('journey.stories') IS NOT NULL THEN
 ALTER TABLE journey.stories ENABLE ROW LEVEL SECURITY;
 ALTER TABLE journey.stories FORCE ROW LEVEL SECURITY;
 CREATE POLICY iam_scoped_read ON journey.stories FOR SELECT USING(iam.tracker_access(project_id,false));
 CREATE POLICY iam_scoped_insert ON journey.stories FOR INSERT WITH CHECK(iam.tracker_access(project_id,true));
 CREATE POLICY iam_scoped_update ON journey.stories FOR UPDATE USING(iam.tracker_access(project_id,true)) WITH CHECK(iam.tracker_access(project_id,true));
 CREATE POLICY iam_scoped_delete ON journey.stories FOR DELETE USING(iam.tracker_access(project_id,true));
 END IF; END $guard$;
DO $guard$ BEGIN IF to_regclass('journey.story_events') IS NOT NULL THEN
 ALTER TABLE journey.story_events ENABLE ROW LEVEL SECURITY;
 ALTER TABLE journey.story_events FORCE ROW LEVEL SECURITY;
 CREATE POLICY iam_scoped_read ON journey.story_events FOR SELECT USING(iam.tracker_access(project_id,false));
 CREATE POLICY iam_scoped_insert ON journey.story_events FOR INSERT WITH CHECK(iam.tracker_access(project_id,true));
 CREATE POLICY iam_scoped_update ON journey.story_events FOR UPDATE USING(iam.tracker_access(project_id,true)) WITH CHECK(iam.tracker_access(project_id,true));
 CREATE POLICY iam_scoped_delete ON journey.story_events FOR DELETE USING(iam.tracker_access(project_id,true));
 END IF; END $guard$;
DO $guard$ BEGIN IF to_regclass('journey.story_findings') IS NOT NULL THEN
 ALTER TABLE journey.story_findings ENABLE ROW LEVEL SECURITY;
 ALTER TABLE journey.story_findings FORCE ROW LEVEL SECURITY;
 CREATE POLICY iam_scoped_read ON journey.story_findings FOR SELECT USING(iam.tracker_access(project_id,false));
 CREATE POLICY iam_scoped_insert ON journey.story_findings FOR INSERT WITH CHECK(iam.tracker_access(project_id,true));
 CREATE POLICY iam_scoped_update ON journey.story_findings FOR UPDATE USING(iam.tracker_access(project_id,true)) WITH CHECK(iam.tracker_access(project_id,true));
 CREATE POLICY iam_scoped_delete ON journey.story_findings FOR DELETE USING(iam.tracker_access(project_id,true));
 END IF; END $guard$;
DO $guard$ BEGIN IF to_regclass('journey.story_versions') IS NOT NULL THEN
 ALTER TABLE journey.story_versions ENABLE ROW LEVEL SECURITY;
 ALTER TABLE journey.story_versions FORCE ROW LEVEL SECURITY;
 CREATE POLICY iam_scoped_read ON journey.story_versions FOR SELECT USING(iam.tracker_access(project_id,false));
 CREATE POLICY iam_scoped_insert ON journey.story_versions FOR INSERT WITH CHECK(false);
 CREATE POLICY iam_scoped_update ON journey.story_versions FOR UPDATE USING(false) WITH CHECK(false);
 CREATE POLICY iam_scoped_delete ON journey.story_versions FOR DELETE USING(false);
 END IF; END $guard$;
DO $guard$ BEGIN IF to_regclass('journey.structure_checks') IS NOT NULL THEN
 ALTER TABLE journey.structure_checks ENABLE ROW LEVEL SECURITY;
 ALTER TABLE journey.structure_checks FORCE ROW LEVEL SECURITY;
 CREATE POLICY iam_scoped_read ON journey.structure_checks FOR SELECT USING(iam.tracker_access(project_id,false));
 CREATE POLICY iam_scoped_insert ON journey.structure_checks FOR INSERT WITH CHECK(iam.tracker_access(project_id,true));
 CREATE POLICY iam_scoped_update ON journey.structure_checks FOR UPDATE USING(iam.tracker_access(project_id,true)) WITH CHECK(iam.tracker_access(project_id,true));
 CREATE POLICY iam_scoped_delete ON journey.structure_checks FOR DELETE USING(iam.tracker_access(project_id,true));
 END IF; END $guard$;
DO $guard$ BEGIN IF to_regclass('journey.structure_decisions') IS NOT NULL THEN
 ALTER TABLE journey.structure_decisions ENABLE ROW LEVEL SECURITY;
 ALTER TABLE journey.structure_decisions FORCE ROW LEVEL SECURITY;
 CREATE POLICY iam_scoped_read ON journey.structure_decisions FOR SELECT USING(iam.tracker_access(project_id,false));
 CREATE POLICY iam_scoped_insert ON journey.structure_decisions FOR INSERT WITH CHECK(false);
 CREATE POLICY iam_scoped_update ON journey.structure_decisions FOR UPDATE USING(false) WITH CHECK(false);
 CREATE POLICY iam_scoped_delete ON journey.structure_decisions FOR DELETE USING(false);
 END IF; END $guard$;
DO $guard$ BEGIN IF to_regclass('journey.structure_versions') IS NOT NULL THEN
 ALTER TABLE journey.structure_versions ENABLE ROW LEVEL SECURITY;
 ALTER TABLE journey.structure_versions FORCE ROW LEVEL SECURITY;
 CREATE POLICY iam_scoped_read ON journey.structure_versions FOR SELECT USING(iam.tracker_access(project_id,false));
 CREATE POLICY iam_scoped_insert ON journey.structure_versions FOR INSERT WITH CHECK(iam.tracker_access(project_id,true));
 CREATE POLICY iam_scoped_update ON journey.structure_versions FOR UPDATE USING(iam.tracker_access(project_id,true)) WITH CHECK(iam.tracker_access(project_id,true));
 CREATE POLICY iam_scoped_delete ON journey.structure_versions FOR DELETE USING(iam.tracker_access(project_id,true));
 END IF; END $guard$;
DO $guard$ BEGIN IF to_regclass('journey.sync_limits') IS NOT NULL THEN
 ALTER TABLE journey.sync_limits ENABLE ROW LEVEL SECURITY;
 ALTER TABLE journey.sync_limits FORCE ROW LEVEL SECURITY;
 CREATE POLICY iam_scoped_read ON journey.sync_limits FOR SELECT USING(iam.tracker_access(project_id,false));
 CREATE POLICY iam_scoped_insert ON journey.sync_limits FOR INSERT WITH CHECK(iam.tracker_access(project_id,true));
 CREATE POLICY iam_scoped_update ON journey.sync_limits FOR UPDATE USING(iam.tracker_access(project_id,true)) WITH CHECK(iam.tracker_access(project_id,true));
 CREATE POLICY iam_scoped_delete ON journey.sync_limits FOR DELETE USING(iam.tracker_access(project_id,true));
 END IF; END $guard$;
DO $guard$ BEGIN IF to_regclass('journey.sync_log') IS NOT NULL THEN
 ALTER TABLE journey.sync_log ENABLE ROW LEVEL SECURITY;
 ALTER TABLE journey.sync_log FORCE ROW LEVEL SECURITY;
 CREATE POLICY iam_scoped_read ON journey.sync_log FOR SELECT USING(iam.tracker_access(project_id,false));
 CREATE POLICY iam_scoped_insert ON journey.sync_log FOR INSERT WITH CHECK(iam.tracker_access(project_id,true));
 CREATE POLICY iam_scoped_update ON journey.sync_log FOR UPDATE USING(iam.tracker_access(project_id,true)) WITH CHECK(iam.tracker_access(project_id,true));
 CREATE POLICY iam_scoped_delete ON journey.sync_log FOR DELETE USING(iam.tracker_access(project_id,true));
 END IF; END $guard$;
DO $guard$ BEGIN IF to_regclass('pm_live.action_context') IS NOT NULL THEN
 ALTER TABLE pm_live.action_context ENABLE ROW LEVEL SECURITY;
 ALTER TABLE pm_live.action_context FORCE ROW LEVEL SECURITY;
 CREATE POLICY iam_scoped_read ON pm_live.action_context FOR SELECT USING(iam.scoped_project_access(project_id,false));
 CREATE POLICY iam_scoped_insert ON pm_live.action_context FOR INSERT WITH CHECK(iam.scoped_project_access(project_id,true));
 CREATE POLICY iam_scoped_update ON pm_live.action_context FOR UPDATE USING(iam.scoped_project_access(project_id,true)) WITH CHECK(iam.scoped_project_access(project_id,true));
 CREATE POLICY iam_scoped_delete ON pm_live.action_context FOR DELETE USING(iam.scoped_project_access(project_id,true));
 END IF; END $guard$;
DO $guard$ BEGIN IF to_regclass('pm_live.actions') IS NOT NULL THEN
 ALTER TABLE pm_live.actions ENABLE ROW LEVEL SECURITY;
 ALTER TABLE pm_live.actions FORCE ROW LEVEL SECURITY;
 CREATE POLICY iam_scoped_read ON pm_live.actions FOR SELECT USING(iam.scoped_project_access(project_id,false));
 CREATE POLICY iam_scoped_insert ON pm_live.actions FOR INSERT WITH CHECK(iam.scoped_project_access(project_id,true));
 CREATE POLICY iam_scoped_update ON pm_live.actions FOR UPDATE USING(iam.scoped_project_access(project_id,true)) WITH CHECK(iam.scoped_project_access(project_id,true));
 CREATE POLICY iam_scoped_delete ON pm_live.actions FOR DELETE USING(iam.scoped_project_access(project_id,true));
 END IF; END $guard$;
DO $guard$ BEGIN IF to_regclass('pm_live.activities') IS NOT NULL THEN
 ALTER TABLE pm_live.activities ENABLE ROW LEVEL SECURITY;
 ALTER TABLE pm_live.activities FORCE ROW LEVEL SECURITY;
 CREATE POLICY iam_scoped_read ON pm_live.activities FOR SELECT USING(iam.scoped_project_access(project_id,false));
 CREATE POLICY iam_scoped_insert ON pm_live.activities FOR INSERT WITH CHECK(iam.scoped_project_access(project_id,true));
 CREATE POLICY iam_scoped_update ON pm_live.activities FOR UPDATE USING(iam.scoped_project_access(project_id,true)) WITH CHECK(iam.scoped_project_access(project_id,true));
 CREATE POLICY iam_scoped_delete ON pm_live.activities FOR DELETE USING(iam.scoped_project_access(project_id,true));
 END IF; END $guard$;
DO $guard$ BEGIN IF to_regclass('pm_live.artifact_approvals') IS NOT NULL THEN
 ALTER TABLE pm_live.artifact_approvals ENABLE ROW LEVEL SECURITY;
 ALTER TABLE pm_live.artifact_approvals FORCE ROW LEVEL SECURITY;
 CREATE POLICY iam_scoped_read ON pm_live.artifact_approvals FOR SELECT USING(iam.scoped_project_access(project_id,false));
 CREATE POLICY iam_scoped_insert ON pm_live.artifact_approvals FOR INSERT WITH CHECK(false);
 CREATE POLICY iam_scoped_update ON pm_live.artifact_approvals FOR UPDATE USING(false) WITH CHECK(false);
 CREATE POLICY iam_scoped_delete ON pm_live.artifact_approvals FOR DELETE USING(false);
 END IF; END $guard$;
DO $guard$ BEGIN IF to_regclass('pm_live.artifact_publications') IS NOT NULL THEN
 ALTER TABLE pm_live.artifact_publications ENABLE ROW LEVEL SECURITY;
 ALTER TABLE pm_live.artifact_publications FORCE ROW LEVEL SECURITY;
 CREATE POLICY iam_scoped_read ON pm_live.artifact_publications FOR SELECT USING(iam.scoped_project_access(project_id,false));
 CREATE POLICY iam_scoped_insert ON pm_live.artifact_publications FOR INSERT WITH CHECK(iam.scoped_project_access(project_id,true));
 CREATE POLICY iam_scoped_update ON pm_live.artifact_publications FOR UPDATE USING(iam.scoped_project_access(project_id,true)) WITH CHECK(iam.scoped_project_access(project_id,true));
 CREATE POLICY iam_scoped_delete ON pm_live.artifact_publications FOR DELETE USING(iam.scoped_project_access(project_id,true));
 END IF; END $guard$;
DO $guard$ BEGIN IF to_regclass('pm_live.artifacts') IS NOT NULL THEN
 ALTER TABLE pm_live.artifacts ENABLE ROW LEVEL SECURITY;
 ALTER TABLE pm_live.artifacts FORCE ROW LEVEL SECURITY;
 CREATE POLICY iam_scoped_read ON pm_live.artifacts FOR SELECT USING(iam.scoped_project_access(project_id,false));
 CREATE POLICY iam_scoped_insert ON pm_live.artifacts FOR INSERT WITH CHECK(iam.scoped_project_access(project_id,true));
 CREATE POLICY iam_scoped_update ON pm_live.artifacts FOR UPDATE USING(iam.scoped_project_access(project_id,true)) WITH CHECK(iam.scoped_project_access(project_id,true));
 CREATE POLICY iam_scoped_delete ON pm_live.artifacts FOR DELETE USING(iam.scoped_project_access(project_id,true));
 END IF; END $guard$;
DO $guard$ BEGIN IF to_regclass('pm_live.commands') IS NOT NULL THEN
 ALTER TABLE pm_live.commands ENABLE ROW LEVEL SECURITY;
 ALTER TABLE pm_live.commands FORCE ROW LEVEL SECURITY;
 CREATE POLICY iam_scoped_read ON pm_live.commands FOR SELECT USING(iam.scoped_project_access(project_id,false));
 CREATE POLICY iam_scoped_insert ON pm_live.commands FOR INSERT WITH CHECK(iam.scoped_project_access(project_id,true));
 CREATE POLICY iam_scoped_update ON pm_live.commands FOR UPDATE USING(iam.scoped_project_access(project_id,true)) WITH CHECK(iam.scoped_project_access(project_id,true));
 CREATE POLICY iam_scoped_delete ON pm_live.commands FOR DELETE USING(iam.scoped_project_access(project_id,true));
 END IF; END $guard$;
DO $guard$ BEGIN IF to_regclass('pm_live.events') IS NOT NULL THEN
 ALTER TABLE pm_live.events ENABLE ROW LEVEL SECURITY;
 ALTER TABLE pm_live.events FORCE ROW LEVEL SECURITY;
 CREATE POLICY iam_scoped_read ON pm_live.events FOR SELECT USING(iam.scoped_project_access(project_id,false));
 CREATE POLICY iam_scoped_insert ON pm_live.events FOR INSERT WITH CHECK(iam.scoped_project_access(project_id,true));
 CREATE POLICY iam_scoped_update ON pm_live.events FOR UPDATE USING(iam.scoped_project_access(project_id,true)) WITH CHECK(iam.scoped_project_access(project_id,true));
 CREATE POLICY iam_scoped_delete ON pm_live.events FOR DELETE USING(iam.scoped_project_access(project_id,true));
 END IF; END $guard$;
DO $guard$ BEGIN IF to_regclass('pm_live.outbox') IS NOT NULL THEN
 ALTER TABLE pm_live.outbox ENABLE ROW LEVEL SECURITY;
 ALTER TABLE pm_live.outbox FORCE ROW LEVEL SECURITY;
 CREATE POLICY iam_scoped_read ON pm_live.outbox FOR SELECT USING(iam.scoped_project_access(project_id,false));
 CREATE POLICY iam_scoped_insert ON pm_live.outbox FOR INSERT WITH CHECK(iam.scoped_project_access(project_id,true));
 CREATE POLICY iam_scoped_update ON pm_live.outbox FOR UPDATE USING(iam.scoped_project_access(project_id,true)) WITH CHECK(iam.scoped_project_access(project_id,true));
 CREATE POLICY iam_scoped_delete ON pm_live.outbox FOR DELETE USING(iam.scoped_project_access(project_id,true));
 END IF; END $guard$;
DO $guard$ BEGIN IF to_regclass('pm_live.producer_secrets') IS NOT NULL THEN
 ALTER TABLE pm_live.producer_secrets ENABLE ROW LEVEL SECURITY;
 ALTER TABLE pm_live.producer_secrets FORCE ROW LEVEL SECURITY;
 CREATE POLICY iam_scoped_read ON pm_live.producer_secrets FOR SELECT USING(false);
 CREATE POLICY iam_scoped_insert ON pm_live.producer_secrets FOR INSERT WITH CHECK(false);
 CREATE POLICY iam_scoped_update ON pm_live.producer_secrets FOR UPDATE USING(false) WITH CHECK(false);
 CREATE POLICY iam_scoped_delete ON pm_live.producer_secrets FOR DELETE USING(false);
 END IF; END $guard$;
DO $guard$ BEGIN IF to_regclass('pm_live.tracker_history_queue') IS NOT NULL THEN
 ALTER TABLE pm_live.tracker_history_queue ENABLE ROW LEVEL SECURITY;
 ALTER TABLE pm_live.tracker_history_queue FORCE ROW LEVEL SECURITY;
 CREATE POLICY iam_scoped_read ON pm_live.tracker_history_queue FOR SELECT USING(iam.scoped_project_access(project_id,false));
 CREATE POLICY iam_scoped_insert ON pm_live.tracker_history_queue FOR INSERT WITH CHECK(iam.scoped_project_access(project_id,true));
 CREATE POLICY iam_scoped_update ON pm_live.tracker_history_queue FOR UPDATE USING(iam.scoped_project_access(project_id,true)) WITH CHECK(iam.scoped_project_access(project_id,true));
 CREATE POLICY iam_scoped_delete ON pm_live.tracker_history_queue FOR DELETE USING(iam.scoped_project_access(project_id,true));
 END IF; END $guard$;
DO $guard$ BEGIN IF to_regclass('pm_planning.adoption_exclusions') IS NOT NULL THEN
 ALTER TABLE pm_planning.adoption_exclusions ENABLE ROW LEVEL SECURITY;
 ALTER TABLE pm_planning.adoption_exclusions FORCE ROW LEVEL SECURITY;
 CREATE POLICY iam_scoped_read ON pm_planning.adoption_exclusions FOR SELECT USING(iam.scoped_project_access(project_id,false));
 CREATE POLICY iam_scoped_insert ON pm_planning.adoption_exclusions FOR INSERT WITH CHECK(iam.scoped_project_access(project_id,true));
 CREATE POLICY iam_scoped_update ON pm_planning.adoption_exclusions FOR UPDATE USING(iam.scoped_project_access(project_id,true)) WITH CHECK(iam.scoped_project_access(project_id,true));
 CREATE POLICY iam_scoped_delete ON pm_planning.adoption_exclusions FOR DELETE USING(iam.scoped_project_access(project_id,true));
 END IF; END $guard$;
DO $guard$ BEGIN IF to_regclass('pm_planning.audit_log') IS NOT NULL THEN
 ALTER TABLE pm_planning.audit_log ENABLE ROW LEVEL SECURITY;
 ALTER TABLE pm_planning.audit_log FORCE ROW LEVEL SECURITY;
 CREATE POLICY iam_scoped_read ON pm_planning.audit_log FOR SELECT USING(iam.scoped_project_access(project_id,false));
 CREATE POLICY iam_scoped_insert ON pm_planning.audit_log FOR INSERT WITH CHECK(false);
 CREATE POLICY iam_scoped_update ON pm_planning.audit_log FOR UPDATE USING(false) WITH CHECK(false);
 CREATE POLICY iam_scoped_delete ON pm_planning.audit_log FOR DELETE USING(false);
 END IF; END $guard$;
DO $guard$ BEGIN IF to_regclass('pm_planning.blocker_answers') IS NOT NULL THEN
 ALTER TABLE pm_planning.blocker_answers ENABLE ROW LEVEL SECURITY;
 ALTER TABLE pm_planning.blocker_answers FORCE ROW LEVEL SECURITY;
 CREATE POLICY iam_scoped_read ON pm_planning.blocker_answers FOR SELECT USING(EXISTS(SELECT 1 FROM pm_planning.blocker_questions p WHERE p.id=blocker_answers.question_id));
 CREATE POLICY iam_scoped_insert ON pm_planning.blocker_answers FOR INSERT WITH CHECK(EXISTS(SELECT 1 FROM pm_planning.blocker_questions scope_parent_0 WHERE scope_parent_0.id=blocker_answers.question_id AND iam.scoped_project_access(scope_parent_0.project_id,true)));
 CREATE POLICY iam_scoped_update ON pm_planning.blocker_answers FOR UPDATE USING(EXISTS(SELECT 1 FROM pm_planning.blocker_questions scope_parent_0 WHERE scope_parent_0.id=blocker_answers.question_id AND iam.scoped_project_access(scope_parent_0.project_id,true))) WITH CHECK(EXISTS(SELECT 1 FROM pm_planning.blocker_questions scope_parent_0 WHERE scope_parent_0.id=blocker_answers.question_id AND iam.scoped_project_access(scope_parent_0.project_id,true)));
 CREATE POLICY iam_scoped_delete ON pm_planning.blocker_answers FOR DELETE USING(EXISTS(SELECT 1 FROM pm_planning.blocker_questions scope_parent_0 WHERE scope_parent_0.id=blocker_answers.question_id AND iam.scoped_project_access(scope_parent_0.project_id,true)));
 END IF; END $guard$;
DO $guard$ BEGIN IF to_regclass('pm_planning.blocker_approvals') IS NOT NULL THEN
 ALTER TABLE pm_planning.blocker_approvals ENABLE ROW LEVEL SECURITY;
 ALTER TABLE pm_planning.blocker_approvals FORCE ROW LEVEL SECURITY;
 CREATE POLICY iam_scoped_read ON pm_planning.blocker_approvals FOR SELECT USING(EXISTS(SELECT 1 FROM pm_planning.blocker_answers p WHERE p.id=blocker_approvals.answer_id));
 CREATE POLICY iam_scoped_insert ON pm_planning.blocker_approvals FOR INSERT WITH CHECK(EXISTS(SELECT 1 FROM pm_planning.blocker_answers scope_parent_0 WHERE scope_parent_0.id=blocker_approvals.answer_id AND EXISTS(SELECT 1 FROM pm_planning.blocker_questions scope_parent_1 WHERE scope_parent_1.id=scope_parent_0.question_id AND iam.scoped_project_access(scope_parent_1.project_id,true))));
 CREATE POLICY iam_scoped_update ON pm_planning.blocker_approvals FOR UPDATE USING(EXISTS(SELECT 1 FROM pm_planning.blocker_answers scope_parent_0 WHERE scope_parent_0.id=blocker_approvals.answer_id AND EXISTS(SELECT 1 FROM pm_planning.blocker_questions scope_parent_1 WHERE scope_parent_1.id=scope_parent_0.question_id AND iam.scoped_project_access(scope_parent_1.project_id,true)))) WITH CHECK(EXISTS(SELECT 1 FROM pm_planning.blocker_answers scope_parent_0 WHERE scope_parent_0.id=blocker_approvals.answer_id AND EXISTS(SELECT 1 FROM pm_planning.blocker_questions scope_parent_1 WHERE scope_parent_1.id=scope_parent_0.question_id AND iam.scoped_project_access(scope_parent_1.project_id,true))));
 CREATE POLICY iam_scoped_delete ON pm_planning.blocker_approvals FOR DELETE USING(EXISTS(SELECT 1 FROM pm_planning.blocker_answers scope_parent_0 WHERE scope_parent_0.id=blocker_approvals.answer_id AND EXISTS(SELECT 1 FROM pm_planning.blocker_questions scope_parent_1 WHERE scope_parent_1.id=scope_parent_0.question_id AND iam.scoped_project_access(scope_parent_1.project_id,true))));
 END IF; END $guard$;
DO $guard$ BEGIN IF to_regclass('pm_planning.blocker_batches') IS NOT NULL THEN
 ALTER TABLE pm_planning.blocker_batches ENABLE ROW LEVEL SECURITY;
 ALTER TABLE pm_planning.blocker_batches FORCE ROW LEVEL SECURITY;
 CREATE POLICY iam_scoped_read ON pm_planning.blocker_batches FOR SELECT USING(iam.scoped_project_access(project_id,false));
 CREATE POLICY iam_scoped_insert ON pm_planning.blocker_batches FOR INSERT WITH CHECK(iam.scoped_project_access(project_id,true));
 CREATE POLICY iam_scoped_update ON pm_planning.blocker_batches FOR UPDATE USING(iam.scoped_project_access(project_id,true)) WITH CHECK(iam.scoped_project_access(project_id,true));
 CREATE POLICY iam_scoped_delete ON pm_planning.blocker_batches FOR DELETE USING(iam.scoped_project_access(project_id,true));
 END IF; END $guard$;
DO $guard$ BEGIN IF to_regclass('pm_planning.blocker_documents') IS NOT NULL THEN
 ALTER TABLE pm_planning.blocker_documents ENABLE ROW LEVEL SECURITY;
 ALTER TABLE pm_planning.blocker_documents FORCE ROW LEVEL SECURITY;
 CREATE POLICY iam_scoped_read ON pm_planning.blocker_documents FOR SELECT USING(iam.scoped_project_access(project_id,false));
 CREATE POLICY iam_scoped_insert ON pm_planning.blocker_documents FOR INSERT WITH CHECK(iam.scoped_project_access(project_id,true));
 CREATE POLICY iam_scoped_update ON pm_planning.blocker_documents FOR UPDATE USING(iam.scoped_project_access(project_id,true)) WITH CHECK(iam.scoped_project_access(project_id,true));
 CREATE POLICY iam_scoped_delete ON pm_planning.blocker_documents FOR DELETE USING(iam.scoped_project_access(project_id,true));
 END IF; END $guard$;
DO $guard$ BEGIN IF to_regclass('pm_planning.blocker_origins') IS NOT NULL THEN
 ALTER TABLE pm_planning.blocker_origins ENABLE ROW LEVEL SECURITY;
 ALTER TABLE pm_planning.blocker_origins FORCE ROW LEVEL SECURITY;
 CREATE POLICY iam_scoped_read ON pm_planning.blocker_origins FOR SELECT USING(EXISTS(SELECT 1 FROM pm_planning.blocker_batches p WHERE p.id=blocker_origins.batch_id));
 CREATE POLICY iam_scoped_insert ON pm_planning.blocker_origins FOR INSERT WITH CHECK(EXISTS(SELECT 1 FROM pm_planning.blocker_batches scope_parent_0 WHERE scope_parent_0.id=blocker_origins.batch_id AND iam.scoped_project_access(scope_parent_0.project_id,true)));
 CREATE POLICY iam_scoped_update ON pm_planning.blocker_origins FOR UPDATE USING(EXISTS(SELECT 1 FROM pm_planning.blocker_batches scope_parent_0 WHERE scope_parent_0.id=blocker_origins.batch_id AND iam.scoped_project_access(scope_parent_0.project_id,true))) WITH CHECK(EXISTS(SELECT 1 FROM pm_planning.blocker_batches scope_parent_0 WHERE scope_parent_0.id=blocker_origins.batch_id AND iam.scoped_project_access(scope_parent_0.project_id,true)));
 CREATE POLICY iam_scoped_delete ON pm_planning.blocker_origins FOR DELETE USING(EXISTS(SELECT 1 FROM pm_planning.blocker_batches scope_parent_0 WHERE scope_parent_0.id=blocker_origins.batch_id AND iam.scoped_project_access(scope_parent_0.project_id,true)));
 END IF; END $guard$;
DO $guard$ BEGIN IF to_regclass('pm_planning.blocker_publications') IS NOT NULL THEN
 ALTER TABLE pm_planning.blocker_publications ENABLE ROW LEVEL SECURITY;
 ALTER TABLE pm_planning.blocker_publications FORCE ROW LEVEL SECURITY;
 CREATE POLICY iam_scoped_read ON pm_planning.blocker_publications FOR SELECT USING(EXISTS(SELECT 1 FROM pm_planning.blocker_answers p WHERE p.id=blocker_publications.answer_id));
 CREATE POLICY iam_scoped_insert ON pm_planning.blocker_publications FOR INSERT WITH CHECK(EXISTS(SELECT 1 FROM pm_planning.blocker_answers scope_parent_0 WHERE scope_parent_0.id=blocker_publications.answer_id AND EXISTS(SELECT 1 FROM pm_planning.blocker_questions scope_parent_1 WHERE scope_parent_1.id=scope_parent_0.question_id AND iam.scoped_project_access(scope_parent_1.project_id,true))));
 CREATE POLICY iam_scoped_update ON pm_planning.blocker_publications FOR UPDATE USING(EXISTS(SELECT 1 FROM pm_planning.blocker_answers scope_parent_0 WHERE scope_parent_0.id=blocker_publications.answer_id AND EXISTS(SELECT 1 FROM pm_planning.blocker_questions scope_parent_1 WHERE scope_parent_1.id=scope_parent_0.question_id AND iam.scoped_project_access(scope_parent_1.project_id,true)))) WITH CHECK(EXISTS(SELECT 1 FROM pm_planning.blocker_answers scope_parent_0 WHERE scope_parent_0.id=blocker_publications.answer_id AND EXISTS(SELECT 1 FROM pm_planning.blocker_questions scope_parent_1 WHERE scope_parent_1.id=scope_parent_0.question_id AND iam.scoped_project_access(scope_parent_1.project_id,true))));
 CREATE POLICY iam_scoped_delete ON pm_planning.blocker_publications FOR DELETE USING(EXISTS(SELECT 1 FROM pm_planning.blocker_answers scope_parent_0 WHERE scope_parent_0.id=blocker_publications.answer_id AND EXISTS(SELECT 1 FROM pm_planning.blocker_questions scope_parent_1 WHERE scope_parent_1.id=scope_parent_0.question_id AND iam.scoped_project_access(scope_parent_1.project_id,true))));
 END IF; END $guard$;
DO $guard$ BEGIN IF to_regclass('pm_planning.blocker_questions') IS NOT NULL THEN
 ALTER TABLE pm_planning.blocker_questions ENABLE ROW LEVEL SECURITY;
 ALTER TABLE pm_planning.blocker_questions FORCE ROW LEVEL SECURITY;
 CREATE POLICY iam_scoped_read ON pm_planning.blocker_questions FOR SELECT USING(iam.scoped_project_access(project_id,false));
 CREATE POLICY iam_scoped_insert ON pm_planning.blocker_questions FOR INSERT WITH CHECK(iam.scoped_project_access(project_id,true));
 CREATE POLICY iam_scoped_update ON pm_planning.blocker_questions FOR UPDATE USING(iam.scoped_project_access(project_id,true)) WITH CHECK(iam.scoped_project_access(project_id,true));
 CREATE POLICY iam_scoped_delete ON pm_planning.blocker_questions FOR DELETE USING(iam.scoped_project_access(project_id,true));
 END IF; END $guard$;
DO $guard$ BEGIN IF to_regclass('pm_planning.blocker_story_links') IS NOT NULL THEN
 ALTER TABLE pm_planning.blocker_story_links ENABLE ROW LEVEL SECURITY;
 ALTER TABLE pm_planning.blocker_story_links FORCE ROW LEVEL SECURITY;
 CREATE POLICY iam_scoped_read ON pm_planning.blocker_story_links FOR SELECT USING(iam.scoped_project_access(project_id,false));
 CREATE POLICY iam_scoped_insert ON pm_planning.blocker_story_links FOR INSERT WITH CHECK(iam.scoped_project_access(project_id,true));
 CREATE POLICY iam_scoped_update ON pm_planning.blocker_story_links FOR UPDATE USING(iam.scoped_project_access(project_id,true)) WITH CHECK(iam.scoped_project_access(project_id,true));
 CREATE POLICY iam_scoped_delete ON pm_planning.blocker_story_links FOR DELETE USING(iam.scoped_project_access(project_id,true));
 END IF; END $guard$;
DO $guard$ BEGIN IF to_regclass('pm_planning.blocker_story_state') IS NOT NULL THEN
 ALTER TABLE pm_planning.blocker_story_state ENABLE ROW LEVEL SECURITY;
 ALTER TABLE pm_planning.blocker_story_state FORCE ROW LEVEL SECURITY;
 CREATE POLICY iam_scoped_read ON pm_planning.blocker_story_state FOR SELECT USING(iam.scoped_project_access(project_id,false));
 CREATE POLICY iam_scoped_insert ON pm_planning.blocker_story_state FOR INSERT WITH CHECK(iam.scoped_project_access(project_id,true));
 CREATE POLICY iam_scoped_update ON pm_planning.blocker_story_state FOR UPDATE USING(iam.scoped_project_access(project_id,true)) WITH CHECK(iam.scoped_project_access(project_id,true));
 CREATE POLICY iam_scoped_delete ON pm_planning.blocker_story_state FOR DELETE USING(iam.scoped_project_access(project_id,true));
 END IF; END $guard$;
DO $guard$ BEGIN IF to_regclass('pm_planning.bootstrap_artifacts') IS NOT NULL THEN
 ALTER TABLE pm_planning.bootstrap_artifacts ENABLE ROW LEVEL SECURITY;
 ALTER TABLE pm_planning.bootstrap_artifacts FORCE ROW LEVEL SECURITY;
 CREATE POLICY iam_scoped_read ON pm_planning.bootstrap_artifacts FOR SELECT USING(EXISTS(SELECT 1 FROM pm_planning.bootstrap_attempts p WHERE p.id=bootstrap_artifacts.attempt_id));
 CREATE POLICY iam_scoped_insert ON pm_planning.bootstrap_artifacts FOR INSERT WITH CHECK(EXISTS(SELECT 1 FROM pm_planning.bootstrap_attempts scope_parent_0 WHERE scope_parent_0.id=bootstrap_artifacts.attempt_id AND EXISTS(SELECT 1 FROM pm_planning.bootstrap_runs scope_parent_1 WHERE scope_parent_1.id=scope_parent_0.run_id AND iam.scoped_project_access(scope_parent_1.project_id,true))));
 CREATE POLICY iam_scoped_update ON pm_planning.bootstrap_artifacts FOR UPDATE USING(EXISTS(SELECT 1 FROM pm_planning.bootstrap_attempts scope_parent_0 WHERE scope_parent_0.id=bootstrap_artifacts.attempt_id AND EXISTS(SELECT 1 FROM pm_planning.bootstrap_runs scope_parent_1 WHERE scope_parent_1.id=scope_parent_0.run_id AND iam.scoped_project_access(scope_parent_1.project_id,true)))) WITH CHECK(EXISTS(SELECT 1 FROM pm_planning.bootstrap_attempts scope_parent_0 WHERE scope_parent_0.id=bootstrap_artifacts.attempt_id AND EXISTS(SELECT 1 FROM pm_planning.bootstrap_runs scope_parent_1 WHERE scope_parent_1.id=scope_parent_0.run_id AND iam.scoped_project_access(scope_parent_1.project_id,true))));
 CREATE POLICY iam_scoped_delete ON pm_planning.bootstrap_artifacts FOR DELETE USING(EXISTS(SELECT 1 FROM pm_planning.bootstrap_attempts scope_parent_0 WHERE scope_parent_0.id=bootstrap_artifacts.attempt_id AND EXISTS(SELECT 1 FROM pm_planning.bootstrap_runs scope_parent_1 WHERE scope_parent_1.id=scope_parent_0.run_id AND iam.scoped_project_access(scope_parent_1.project_id,true))));
 END IF; END $guard$;
DO $guard$ BEGIN IF to_regclass('pm_planning.bootstrap_attempts') IS NOT NULL THEN
 ALTER TABLE pm_planning.bootstrap_attempts ENABLE ROW LEVEL SECURITY;
 ALTER TABLE pm_planning.bootstrap_attempts FORCE ROW LEVEL SECURITY;
 CREATE POLICY iam_scoped_read ON pm_planning.bootstrap_attempts FOR SELECT USING(EXISTS(SELECT 1 FROM pm_planning.bootstrap_runs p WHERE p.id=bootstrap_attempts.run_id));
 CREATE POLICY iam_scoped_insert ON pm_planning.bootstrap_attempts FOR INSERT WITH CHECK(EXISTS(SELECT 1 FROM pm_planning.bootstrap_runs scope_parent_0 WHERE scope_parent_0.id=bootstrap_attempts.run_id AND iam.scoped_project_access(scope_parent_0.project_id,true)));
 CREATE POLICY iam_scoped_update ON pm_planning.bootstrap_attempts FOR UPDATE USING(EXISTS(SELECT 1 FROM pm_planning.bootstrap_runs scope_parent_0 WHERE scope_parent_0.id=bootstrap_attempts.run_id AND iam.scoped_project_access(scope_parent_0.project_id,true))) WITH CHECK(EXISTS(SELECT 1 FROM pm_planning.bootstrap_runs scope_parent_0 WHERE scope_parent_0.id=bootstrap_attempts.run_id AND iam.scoped_project_access(scope_parent_0.project_id,true)));
 CREATE POLICY iam_scoped_delete ON pm_planning.bootstrap_attempts FOR DELETE USING(EXISTS(SELECT 1 FROM pm_planning.bootstrap_runs scope_parent_0 WHERE scope_parent_0.id=bootstrap_attempts.run_id AND iam.scoped_project_access(scope_parent_0.project_id,true)));
 END IF; END $guard$;
DO $guard$ BEGIN IF to_regclass('pm_planning.bootstrap_dependencies') IS NOT NULL THEN
 ALTER TABLE pm_planning.bootstrap_dependencies ENABLE ROW LEVEL SECURITY;
 ALTER TABLE pm_planning.bootstrap_dependencies FORCE ROW LEVEL SECURITY;
 CREATE POLICY iam_scoped_read ON pm_planning.bootstrap_dependencies FOR SELECT USING(EXISTS(SELECT 1 FROM pm_planning.bootstrap_artifacts p WHERE p.id=bootstrap_dependencies.artifact_id));
 CREATE POLICY iam_scoped_insert ON pm_planning.bootstrap_dependencies FOR INSERT WITH CHECK(EXISTS(SELECT 1 FROM pm_planning.bootstrap_artifacts scope_parent_0 WHERE scope_parent_0.id=bootstrap_dependencies.artifact_id AND EXISTS(SELECT 1 FROM pm_planning.bootstrap_attempts scope_parent_1 WHERE scope_parent_1.id=scope_parent_0.attempt_id AND EXISTS(SELECT 1 FROM pm_planning.bootstrap_runs scope_parent_2 WHERE scope_parent_2.id=scope_parent_1.run_id AND iam.scoped_project_access(scope_parent_2.project_id,true)))));
 CREATE POLICY iam_scoped_update ON pm_planning.bootstrap_dependencies FOR UPDATE USING(EXISTS(SELECT 1 FROM pm_planning.bootstrap_artifacts scope_parent_0 WHERE scope_parent_0.id=bootstrap_dependencies.artifact_id AND EXISTS(SELECT 1 FROM pm_planning.bootstrap_attempts scope_parent_1 WHERE scope_parent_1.id=scope_parent_0.attempt_id AND EXISTS(SELECT 1 FROM pm_planning.bootstrap_runs scope_parent_2 WHERE scope_parent_2.id=scope_parent_1.run_id AND iam.scoped_project_access(scope_parent_2.project_id,true))))) WITH CHECK(EXISTS(SELECT 1 FROM pm_planning.bootstrap_artifacts scope_parent_0 WHERE scope_parent_0.id=bootstrap_dependencies.artifact_id AND EXISTS(SELECT 1 FROM pm_planning.bootstrap_attempts scope_parent_1 WHERE scope_parent_1.id=scope_parent_0.attempt_id AND EXISTS(SELECT 1 FROM pm_planning.bootstrap_runs scope_parent_2 WHERE scope_parent_2.id=scope_parent_1.run_id AND iam.scoped_project_access(scope_parent_2.project_id,true)))));
 CREATE POLICY iam_scoped_delete ON pm_planning.bootstrap_dependencies FOR DELETE USING(EXISTS(SELECT 1 FROM pm_planning.bootstrap_artifacts scope_parent_0 WHERE scope_parent_0.id=bootstrap_dependencies.artifact_id AND EXISTS(SELECT 1 FROM pm_planning.bootstrap_attempts scope_parent_1 WHERE scope_parent_1.id=scope_parent_0.attempt_id AND EXISTS(SELECT 1 FROM pm_planning.bootstrap_runs scope_parent_2 WHERE scope_parent_2.id=scope_parent_1.run_id AND iam.scoped_project_access(scope_parent_2.project_id,true)))));
 END IF; END $guard$;
DO $guard$ BEGIN IF to_regclass('pm_planning.bootstrap_runs') IS NOT NULL THEN
 ALTER TABLE pm_planning.bootstrap_runs ENABLE ROW LEVEL SECURITY;
 ALTER TABLE pm_planning.bootstrap_runs FORCE ROW LEVEL SECURITY;
 CREATE POLICY iam_scoped_read ON pm_planning.bootstrap_runs FOR SELECT USING(iam.scoped_project_access(project_id,false));
 CREATE POLICY iam_scoped_insert ON pm_planning.bootstrap_runs FOR INSERT WITH CHECK(iam.scoped_project_access(project_id,true));
 CREATE POLICY iam_scoped_update ON pm_planning.bootstrap_runs FOR UPDATE USING(iam.scoped_project_access(project_id,true)) WITH CHECK(iam.scoped_project_access(project_id,true));
 CREATE POLICY iam_scoped_delete ON pm_planning.bootstrap_runs FOR DELETE USING(iam.scoped_project_access(project_id,true));
 END IF; END $guard$;
DO $guard$ BEGIN IF to_regclass('pm_planning.change_requests') IS NOT NULL THEN
 ALTER TABLE pm_planning.change_requests ENABLE ROW LEVEL SECURITY;
 ALTER TABLE pm_planning.change_requests FORCE ROW LEVEL SECURITY;
 CREATE POLICY iam_scoped_read ON pm_planning.change_requests FOR SELECT USING(iam.scoped_project_access(project_id,false));
 CREATE POLICY iam_scoped_insert ON pm_planning.change_requests FOR INSERT WITH CHECK(iam.scoped_project_access(project_id,true));
 CREATE POLICY iam_scoped_update ON pm_planning.change_requests FOR UPDATE USING(iam.scoped_project_access(project_id,true)) WITH CHECK(iam.scoped_project_access(project_id,true));
 CREATE POLICY iam_scoped_delete ON pm_planning.change_requests FOR DELETE USING(iam.scoped_project_access(project_id,true));
 END IF; END $guard$;
DO $guard$ BEGIN IF to_regclass('pm_planning.diagram_passes') IS NOT NULL THEN
 ALTER TABLE pm_planning.diagram_passes ENABLE ROW LEVEL SECURITY;
 ALTER TABLE pm_planning.diagram_passes FORCE ROW LEVEL SECURITY;
 CREATE POLICY iam_scoped_read ON pm_planning.diagram_passes FOR SELECT USING(iam.scoped_project_access(project_id,false));
 CREATE POLICY iam_scoped_insert ON pm_planning.diagram_passes FOR INSERT WITH CHECK(iam.scoped_project_access(project_id,true));
 CREATE POLICY iam_scoped_update ON pm_planning.diagram_passes FOR UPDATE USING(iam.scoped_project_access(project_id,true)) WITH CHECK(iam.scoped_project_access(project_id,true));
 CREATE POLICY iam_scoped_delete ON pm_planning.diagram_passes FOR DELETE USING(iam.scoped_project_access(project_id,true));
 END IF; END $guard$;
DO $guard$ BEGIN IF to_regclass('pm_planning.diagram_registry') IS NOT NULL THEN
 ALTER TABLE pm_planning.diagram_registry ENABLE ROW LEVEL SECURITY;
 ALTER TABLE pm_planning.diagram_registry FORCE ROW LEVEL SECURITY;
 CREATE POLICY iam_scoped_read ON pm_planning.diagram_registry FOR SELECT USING(iam.scoped_project_access(project_id,false));
 CREATE POLICY iam_scoped_insert ON pm_planning.diagram_registry FOR INSERT WITH CHECK(iam.scoped_project_access(project_id,true));
 CREATE POLICY iam_scoped_update ON pm_planning.diagram_registry FOR UPDATE USING(iam.scoped_project_access(project_id,true)) WITH CHECK(iam.scoped_project_access(project_id,true));
 CREATE POLICY iam_scoped_delete ON pm_planning.diagram_registry FOR DELETE USING(iam.scoped_project_access(project_id,true));
 END IF; END $guard$;
DO $guard$ BEGIN IF to_regclass('pm_planning.diagram_revisions') IS NOT NULL THEN
 ALTER TABLE pm_planning.diagram_revisions ENABLE ROW LEVEL SECURITY;
 ALTER TABLE pm_planning.diagram_revisions FORCE ROW LEVEL SECURITY;
 CREATE POLICY iam_scoped_read ON pm_planning.diagram_revisions FOR SELECT USING(EXISTS(SELECT 1 FROM pm_planning.diagram_registry p WHERE p.diagram_id=diagram_revisions.diagram_id));
 CREATE POLICY iam_scoped_insert ON pm_planning.diagram_revisions FOR INSERT WITH CHECK(EXISTS(SELECT 1 FROM pm_planning.diagram_registry scope_parent_0 WHERE scope_parent_0.diagram_id=diagram_revisions.diagram_id AND iam.scoped_project_access(scope_parent_0.project_id,true)));
 CREATE POLICY iam_scoped_update ON pm_planning.diagram_revisions FOR UPDATE USING(EXISTS(SELECT 1 FROM pm_planning.diagram_registry scope_parent_0 WHERE scope_parent_0.diagram_id=diagram_revisions.diagram_id AND iam.scoped_project_access(scope_parent_0.project_id,true))) WITH CHECK(EXISTS(SELECT 1 FROM pm_planning.diagram_registry scope_parent_0 WHERE scope_parent_0.diagram_id=diagram_revisions.diagram_id AND iam.scoped_project_access(scope_parent_0.project_id,true)));
 CREATE POLICY iam_scoped_delete ON pm_planning.diagram_revisions FOR DELETE USING(EXISTS(SELECT 1 FROM pm_planning.diagram_registry scope_parent_0 WHERE scope_parent_0.diagram_id=diagram_revisions.diagram_id AND iam.scoped_project_access(scope_parent_0.project_id,true)));
 END IF; END $guard$;
DO $guard$ BEGIN IF to_regclass('pm_planning.doc_epic_map') IS NOT NULL THEN
 ALTER TABLE pm_planning.doc_epic_map ENABLE ROW LEVEL SECURITY;
 ALTER TABLE pm_planning.doc_epic_map FORCE ROW LEVEL SECURITY;
 CREATE POLICY iam_scoped_read ON pm_planning.doc_epic_map FOR SELECT USING(iam.scoped_project_access(project_id,false));
 CREATE POLICY iam_scoped_insert ON pm_planning.doc_epic_map FOR INSERT WITH CHECK(iam.scoped_project_access(project_id,true));
 CREATE POLICY iam_scoped_update ON pm_planning.doc_epic_map FOR UPDATE USING(iam.scoped_project_access(project_id,true)) WITH CHECK(iam.scoped_project_access(project_id,true));
 CREATE POLICY iam_scoped_delete ON pm_planning.doc_epic_map FOR DELETE USING(iam.scoped_project_access(project_id,true));
 END IF; END $guard$;
DO $guard$ BEGIN IF to_regclass('pm_planning.epic_cleanup') IS NOT NULL THEN
 ALTER TABLE pm_planning.epic_cleanup ENABLE ROW LEVEL SECURITY;
 ALTER TABLE pm_planning.epic_cleanup FORCE ROW LEVEL SECURITY;
 CREATE POLICY iam_scoped_read ON pm_planning.epic_cleanup FOR SELECT USING(iam.scoped_project_access(project_id,false));
 CREATE POLICY iam_scoped_insert ON pm_planning.epic_cleanup FOR INSERT WITH CHECK(iam.scoped_project_access(project_id,true));
 CREATE POLICY iam_scoped_update ON pm_planning.epic_cleanup FOR UPDATE USING(iam.scoped_project_access(project_id,true)) WITH CHECK(iam.scoped_project_access(project_id,true));
 CREATE POLICY iam_scoped_delete ON pm_planning.epic_cleanup FOR DELETE USING(iam.scoped_project_access(project_id,true));
 END IF; END $guard$;
DO $guard$ BEGIN IF to_regclass('pm_planning.epic_decisions') IS NOT NULL THEN
 ALTER TABLE pm_planning.epic_decisions ENABLE ROW LEVEL SECURITY;
 ALTER TABLE pm_planning.epic_decisions FORCE ROW LEVEL SECURITY;
 CREATE POLICY iam_scoped_read ON pm_planning.epic_decisions FOR SELECT USING(iam.scoped_project_access(project_id,false));
 CREATE POLICY iam_scoped_insert ON pm_planning.epic_decisions FOR INSERT WITH CHECK(iam.scoped_project_access(project_id,true));
 CREATE POLICY iam_scoped_update ON pm_planning.epic_decisions FOR UPDATE USING(iam.scoped_project_access(project_id,true)) WITH CHECK(iam.scoped_project_access(project_id,true));
 CREATE POLICY iam_scoped_delete ON pm_planning.epic_decisions FOR DELETE USING(iam.scoped_project_access(project_id,true));
 END IF; END $guard$;
DO $guard$ BEGIN IF to_regclass('pm_planning.epic_merge_aliases') IS NOT NULL THEN
 ALTER TABLE pm_planning.epic_merge_aliases ENABLE ROW LEVEL SECURITY;
 ALTER TABLE pm_planning.epic_merge_aliases FORCE ROW LEVEL SECURITY;
 CREATE POLICY iam_scoped_read ON pm_planning.epic_merge_aliases FOR SELECT USING(iam.scoped_project_access(project_id,false));
 CREATE POLICY iam_scoped_insert ON pm_planning.epic_merge_aliases FOR INSERT WITH CHECK(iam.scoped_project_access(project_id,true));
 CREATE POLICY iam_scoped_update ON pm_planning.epic_merge_aliases FOR UPDATE USING(iam.scoped_project_access(project_id,true)) WITH CHECK(iam.scoped_project_access(project_id,true));
 CREATE POLICY iam_scoped_delete ON pm_planning.epic_merge_aliases FOR DELETE USING(iam.scoped_project_access(project_id,true));
 END IF; END $guard$;
DO $guard$ BEGIN IF to_regclass('pm_planning.epic_planning_checkpoints') IS NOT NULL THEN
 ALTER TABLE pm_planning.epic_planning_checkpoints ENABLE ROW LEVEL SECURITY;
 ALTER TABLE pm_planning.epic_planning_checkpoints FORCE ROW LEVEL SECURITY;
 CREATE POLICY iam_scoped_read ON pm_planning.epic_planning_checkpoints FOR SELECT USING(iam.scoped_project_access(project_id,false));
 CREATE POLICY iam_scoped_insert ON pm_planning.epic_planning_checkpoints FOR INSERT WITH CHECK(iam.scoped_project_access(project_id,true));
 CREATE POLICY iam_scoped_update ON pm_planning.epic_planning_checkpoints FOR UPDATE USING(iam.scoped_project_access(project_id,true)) WITH CHECK(iam.scoped_project_access(project_id,true));
 CREATE POLICY iam_scoped_delete ON pm_planning.epic_planning_checkpoints FOR DELETE USING(iam.scoped_project_access(project_id,true));
 END IF; END $guard$;
DO $guard$ BEGIN IF to_regclass('pm_planning.epic_planning_revisions') IS NOT NULL THEN
 ALTER TABLE pm_planning.epic_planning_revisions ENABLE ROW LEVEL SECURITY;
 ALTER TABLE pm_planning.epic_planning_revisions FORCE ROW LEVEL SECURITY;
 CREATE POLICY iam_scoped_read ON pm_planning.epic_planning_revisions FOR SELECT USING(iam.scoped_project_access(project_id,false));
 CREATE POLICY iam_scoped_insert ON pm_planning.epic_planning_revisions FOR INSERT WITH CHECK(iam.scoped_project_access(project_id,true));
 CREATE POLICY iam_scoped_update ON pm_planning.epic_planning_revisions FOR UPDATE USING(iam.scoped_project_access(project_id,true)) WITH CHECK(iam.scoped_project_access(project_id,true));
 CREATE POLICY iam_scoped_delete ON pm_planning.epic_planning_revisions FOR DELETE USING(iam.scoped_project_access(project_id,true));
 END IF; END $guard$;
DO $guard$ BEGIN IF to_regclass('pm_planning.epic_registry') IS NOT NULL THEN
 ALTER TABLE pm_planning.epic_registry ENABLE ROW LEVEL SECURITY;
 ALTER TABLE pm_planning.epic_registry FORCE ROW LEVEL SECURITY;
 CREATE POLICY iam_scoped_read ON pm_planning.epic_registry FOR SELECT USING(iam.scoped_project_access(project_id,false));
 CREATE POLICY iam_scoped_insert ON pm_planning.epic_registry FOR INSERT WITH CHECK(iam.scoped_project_access(project_id,true));
 CREATE POLICY iam_scoped_update ON pm_planning.epic_registry FOR UPDATE USING(iam.scoped_project_access(project_id,true)) WITH CHECK(iam.scoped_project_access(project_id,true));
 CREATE POLICY iam_scoped_delete ON pm_planning.epic_registry FOR DELETE USING(iam.scoped_project_access(project_id,true));
 END IF; END $guard$;
DO $guard$ BEGIN IF to_regclass('pm_planning.epic_structure') IS NOT NULL THEN
 ALTER TABLE pm_planning.epic_structure ENABLE ROW LEVEL SECURITY;
 ALTER TABLE pm_planning.epic_structure FORCE ROW LEVEL SECURITY;
 CREATE POLICY iam_scoped_read ON pm_planning.epic_structure FOR SELECT USING(iam.scoped_project_access(project_id,false));
 CREATE POLICY iam_scoped_insert ON pm_planning.epic_structure FOR INSERT WITH CHECK(iam.scoped_project_access(project_id,true));
 CREATE POLICY iam_scoped_update ON pm_planning.epic_structure FOR UPDATE USING(iam.scoped_project_access(project_id,true)) WITH CHECK(iam.scoped_project_access(project_id,true));
 CREATE POLICY iam_scoped_delete ON pm_planning.epic_structure FOR DELETE USING(iam.scoped_project_access(project_id,true));
 END IF; END $guard$;
DO $guard$ BEGIN IF to_regclass('pm_planning.epic_structure_bindings') IS NOT NULL THEN
 ALTER TABLE pm_planning.epic_structure_bindings ENABLE ROW LEVEL SECURITY;
 ALTER TABLE pm_planning.epic_structure_bindings FORCE ROW LEVEL SECURITY;
 CREATE POLICY iam_scoped_read ON pm_planning.epic_structure_bindings FOR SELECT USING(iam.scoped_project_access(project_id,false));
 CREATE POLICY iam_scoped_insert ON pm_planning.epic_structure_bindings FOR INSERT WITH CHECK(iam.scoped_project_access(project_id,true));
 CREATE POLICY iam_scoped_update ON pm_planning.epic_structure_bindings FOR UPDATE USING(iam.scoped_project_access(project_id,true)) WITH CHECK(iam.scoped_project_access(project_id,true));
 CREATE POLICY iam_scoped_delete ON pm_planning.epic_structure_bindings FOR DELETE USING(iam.scoped_project_access(project_id,true));
 END IF; END $guard$;
DO $guard$ BEGIN IF to_regclass('pm_planning.epic_structure_drafts') IS NOT NULL THEN
 ALTER TABLE pm_planning.epic_structure_drafts ENABLE ROW LEVEL SECURITY;
 ALTER TABLE pm_planning.epic_structure_drafts FORCE ROW LEVEL SECURITY;
 CREATE POLICY iam_scoped_read ON pm_planning.epic_structure_drafts FOR SELECT USING(iam.scoped_project_access(project_id,false));
 CREATE POLICY iam_scoped_insert ON pm_planning.epic_structure_drafts FOR INSERT WITH CHECK(iam.scoped_project_access(project_id,true));
 CREATE POLICY iam_scoped_update ON pm_planning.epic_structure_drafts FOR UPDATE USING(iam.scoped_project_access(project_id,true)) WITH CHECK(iam.scoped_project_access(project_id,true));
 CREATE POLICY iam_scoped_delete ON pm_planning.epic_structure_drafts FOR DELETE USING(iam.scoped_project_access(project_id,true));
 END IF; END $guard$;
DO $guard$ BEGIN IF to_regclass('pm_planning.epic_structure_owners') IS NOT NULL THEN
 ALTER TABLE pm_planning.epic_structure_owners ENABLE ROW LEVEL SECURITY;
 ALTER TABLE pm_planning.epic_structure_owners FORCE ROW LEVEL SECURITY;
 CREATE POLICY iam_scoped_read ON pm_planning.epic_structure_owners FOR SELECT USING(iam.scoped_project_access(project_id,false));
 CREATE POLICY iam_scoped_insert ON pm_planning.epic_structure_owners FOR INSERT WITH CHECK(iam.scoped_project_access(project_id,true));
 CREATE POLICY iam_scoped_update ON pm_planning.epic_structure_owners FOR UPDATE USING(iam.scoped_project_access(project_id,true)) WITH CHECK(iam.scoped_project_access(project_id,true));
 CREATE POLICY iam_scoped_delete ON pm_planning.epic_structure_owners FOR DELETE USING(iam.scoped_project_access(project_id,true));
 END IF; END $guard$;
DO $guard$ BEGIN IF to_regclass('pm_planning.epic_sync_snapshots') IS NOT NULL THEN
 ALTER TABLE pm_planning.epic_sync_snapshots ENABLE ROW LEVEL SECURITY;
 ALTER TABLE pm_planning.epic_sync_snapshots FORCE ROW LEVEL SECURITY;
 CREATE POLICY iam_scoped_read ON pm_planning.epic_sync_snapshots FOR SELECT USING(iam.scoped_project_access(project_id,false));
 CREATE POLICY iam_scoped_insert ON pm_planning.epic_sync_snapshots FOR INSERT WITH CHECK(iam.scoped_project_access(project_id,true));
 CREATE POLICY iam_scoped_update ON pm_planning.epic_sync_snapshots FOR UPDATE USING(iam.scoped_project_access(project_id,true)) WITH CHECK(iam.scoped_project_access(project_id,true));
 CREATE POLICY iam_scoped_delete ON pm_planning.epic_sync_snapshots FOR DELETE USING(iam.scoped_project_access(project_id,true));
 END IF; END $guard$;
DO $guard$ BEGIN IF to_regclass('pm_planning.epics') IS NOT NULL THEN
 ALTER TABLE pm_planning.epics ENABLE ROW LEVEL SECURITY;
 ALTER TABLE pm_planning.epics FORCE ROW LEVEL SECURITY;
 CREATE POLICY iam_scoped_read ON pm_planning.epics FOR SELECT USING(iam.scoped_project_access(project_id,false));
 CREATE POLICY iam_scoped_insert ON pm_planning.epics FOR INSERT WITH CHECK(iam.scoped_project_access(project_id,true));
 CREATE POLICY iam_scoped_update ON pm_planning.epics FOR UPDATE USING(iam.scoped_project_access(project_id,true)) WITH CHECK(iam.scoped_project_access(project_id,true));
 CREATE POLICY iam_scoped_delete ON pm_planning.epics FOR DELETE USING(iam.scoped_project_access(project_id,true));
 END IF; END $guard$;
DO $guard$ BEGIN IF to_regclass('pm_planning.event_outbox') IS NOT NULL THEN
 ALTER TABLE pm_planning.event_outbox ENABLE ROW LEVEL SECURITY;
 ALTER TABLE pm_planning.event_outbox FORCE ROW LEVEL SECURITY;
 CREATE POLICY iam_scoped_read ON pm_planning.event_outbox FOR SELECT USING(iam.scoped_project_access(project_id,false));
 CREATE POLICY iam_scoped_insert ON pm_planning.event_outbox FOR INSERT WITH CHECK(iam.scoped_project_access(project_id,true));
 CREATE POLICY iam_scoped_update ON pm_planning.event_outbox FOR UPDATE USING(iam.scoped_project_access(project_id,true)) WITH CHECK(iam.scoped_project_access(project_id,true));
 CREATE POLICY iam_scoped_delete ON pm_planning.event_outbox FOR DELETE USING(iam.scoped_project_access(project_id,true));
 END IF; END $guard$;
DO $guard$ BEGIN IF to_regclass('pm_planning.llm_calls') IS NOT NULL THEN
 ALTER TABLE pm_planning.llm_calls ENABLE ROW LEVEL SECURITY;
 ALTER TABLE pm_planning.llm_calls FORCE ROW LEVEL SECURITY;
 CREATE POLICY iam_scoped_read ON pm_planning.llm_calls FOR SELECT USING(EXISTS(SELECT 1 FROM pm_planning.operations p WHERE p.id=llm_calls.operation_id));
 CREATE POLICY iam_scoped_insert ON pm_planning.llm_calls FOR INSERT WITH CHECK(EXISTS(SELECT 1 FROM pm_planning.operations scope_parent_0 WHERE scope_parent_0.id=llm_calls.operation_id AND iam.scoped_project_access(scope_parent_0.project_id,true)));
 CREATE POLICY iam_scoped_update ON pm_planning.llm_calls FOR UPDATE USING(EXISTS(SELECT 1 FROM pm_planning.operations scope_parent_0 WHERE scope_parent_0.id=llm_calls.operation_id AND iam.scoped_project_access(scope_parent_0.project_id,true))) WITH CHECK(EXISTS(SELECT 1 FROM pm_planning.operations scope_parent_0 WHERE scope_parent_0.id=llm_calls.operation_id AND iam.scoped_project_access(scope_parent_0.project_id,true)));
 CREATE POLICY iam_scoped_delete ON pm_planning.llm_calls FOR DELETE USING(EXISTS(SELECT 1 FROM pm_planning.operations scope_parent_0 WHERE scope_parent_0.id=llm_calls.operation_id AND iam.scoped_project_access(scope_parent_0.project_id,true)));
 END IF; END $guard$;
DO $guard$ BEGIN IF to_regclass('pm_planning.llm_checkpoints') IS NOT NULL THEN
 ALTER TABLE pm_planning.llm_checkpoints ENABLE ROW LEVEL SECURITY;
 ALTER TABLE pm_planning.llm_checkpoints FORCE ROW LEVEL SECURITY;
 CREATE POLICY iam_scoped_read ON pm_planning.llm_checkpoints FOR SELECT USING(EXISTS(SELECT 1 FROM pm_planning.llm_calls p WHERE p.id=llm_checkpoints.call_id));
 CREATE POLICY iam_scoped_insert ON pm_planning.llm_checkpoints FOR INSERT WITH CHECK(EXISTS(SELECT 1 FROM pm_planning.llm_calls scope_parent_0 WHERE scope_parent_0.id=llm_checkpoints.call_id AND EXISTS(SELECT 1 FROM pm_planning.operations scope_parent_1 WHERE scope_parent_1.id=scope_parent_0.operation_id AND iam.scoped_project_access(scope_parent_1.project_id,true))));
 CREATE POLICY iam_scoped_update ON pm_planning.llm_checkpoints FOR UPDATE USING(EXISTS(SELECT 1 FROM pm_planning.llm_calls scope_parent_0 WHERE scope_parent_0.id=llm_checkpoints.call_id AND EXISTS(SELECT 1 FROM pm_planning.operations scope_parent_1 WHERE scope_parent_1.id=scope_parent_0.operation_id AND iam.scoped_project_access(scope_parent_1.project_id,true)))) WITH CHECK(EXISTS(SELECT 1 FROM pm_planning.llm_calls scope_parent_0 WHERE scope_parent_0.id=llm_checkpoints.call_id AND EXISTS(SELECT 1 FROM pm_planning.operations scope_parent_1 WHERE scope_parent_1.id=scope_parent_0.operation_id AND iam.scoped_project_access(scope_parent_1.project_id,true))));
 CREATE POLICY iam_scoped_delete ON pm_planning.llm_checkpoints FOR DELETE USING(EXISTS(SELECT 1 FROM pm_planning.llm_calls scope_parent_0 WHERE scope_parent_0.id=llm_checkpoints.call_id AND EXISTS(SELECT 1 FROM pm_planning.operations scope_parent_1 WHERE scope_parent_1.id=scope_parent_0.operation_id AND iam.scoped_project_access(scope_parent_1.project_id,true))));
 END IF; END $guard$;
DO $guard$ BEGIN IF to_regclass('pm_planning.llm_results') IS NOT NULL THEN
 ALTER TABLE pm_planning.llm_results ENABLE ROW LEVEL SECURITY;
 ALTER TABLE pm_planning.llm_results FORCE ROW LEVEL SECURITY;
 CREATE POLICY iam_scoped_read ON pm_planning.llm_results FOR SELECT USING(EXISTS(SELECT 1 FROM pm_planning.operations p WHERE p.id=llm_results.operation_id));
 CREATE POLICY iam_scoped_insert ON pm_planning.llm_results FOR INSERT WITH CHECK(EXISTS(SELECT 1 FROM pm_planning.operations scope_parent_0 WHERE scope_parent_0.id=llm_results.operation_id AND iam.scoped_project_access(scope_parent_0.project_id,true)));
 CREATE POLICY iam_scoped_update ON pm_planning.llm_results FOR UPDATE USING(EXISTS(SELECT 1 FROM pm_planning.operations scope_parent_0 WHERE scope_parent_0.id=llm_results.operation_id AND iam.scoped_project_access(scope_parent_0.project_id,true))) WITH CHECK(EXISTS(SELECT 1 FROM pm_planning.operations scope_parent_0 WHERE scope_parent_0.id=llm_results.operation_id AND iam.scoped_project_access(scope_parent_0.project_id,true)));
 CREATE POLICY iam_scoped_delete ON pm_planning.llm_results FOR DELETE USING(EXISTS(SELECT 1 FROM pm_planning.operations scope_parent_0 WHERE scope_parent_0.id=llm_results.operation_id AND iam.scoped_project_access(scope_parent_0.project_id,true)));
 END IF; END $guard$;
DO $guard$ BEGIN IF to_regclass('pm_planning.mode_transitions') IS NOT NULL THEN
 ALTER TABLE pm_planning.mode_transitions ENABLE ROW LEVEL SECURITY;
 ALTER TABLE pm_planning.mode_transitions FORCE ROW LEVEL SECURITY;
 CREATE POLICY iam_scoped_read ON pm_planning.mode_transitions FOR SELECT USING(iam.scoped_project_access(project_id,false));
 CREATE POLICY iam_scoped_insert ON pm_planning.mode_transitions FOR INSERT WITH CHECK(iam.scoped_project_access(project_id,true));
 CREATE POLICY iam_scoped_update ON pm_planning.mode_transitions FOR UPDATE USING(iam.scoped_project_access(project_id,true)) WITH CHECK(iam.scoped_project_access(project_id,true));
 CREATE POLICY iam_scoped_delete ON pm_planning.mode_transitions FOR DELETE USING(iam.scoped_project_access(project_id,true));
 END IF; END $guard$;
DO $guard$ BEGIN IF to_regclass('pm_planning.model_lanes') IS NOT NULL THEN
 ALTER TABLE pm_planning.model_lanes ENABLE ROW LEVEL SECURITY;
 ALTER TABLE pm_planning.model_lanes FORCE ROW LEVEL SECURITY;
 CREATE POLICY iam_scoped_read ON pm_planning.model_lanes FOR SELECT USING(false);
 CREATE POLICY iam_scoped_insert ON pm_planning.model_lanes FOR INSERT WITH CHECK(false);
 CREATE POLICY iam_scoped_update ON pm_planning.model_lanes FOR UPDATE USING(false) WITH CHECK(false);
 CREATE POLICY iam_scoped_delete ON pm_planning.model_lanes FOR DELETE USING(false);
 END IF; END $guard$;
DO $guard$ BEGIN IF to_regclass('pm_planning.operations') IS NOT NULL THEN
 ALTER TABLE pm_planning.operations ENABLE ROW LEVEL SECURITY;
 ALTER TABLE pm_planning.operations FORCE ROW LEVEL SECURITY;
 CREATE POLICY iam_scoped_read ON pm_planning.operations FOR SELECT USING(iam.scoped_project_access(project_id,false));
 CREATE POLICY iam_scoped_insert ON pm_planning.operations FOR INSERT WITH CHECK(iam.scoped_project_access(project_id,true));
 CREATE POLICY iam_scoped_update ON pm_planning.operations FOR UPDATE USING(iam.scoped_project_access(project_id,true)) WITH CHECK(iam.scoped_project_access(project_id,true));
 CREATE POLICY iam_scoped_delete ON pm_planning.operations FOR DELETE USING(iam.scoped_project_access(project_id,true));
 END IF; END $guard$;
DO $guard$ BEGIN IF to_regclass('pm_planning.planning_embeddings') IS NOT NULL THEN
 ALTER TABLE pm_planning.planning_embeddings ENABLE ROW LEVEL SECURITY;
 ALTER TABLE pm_planning.planning_embeddings FORCE ROW LEVEL SECURITY;
 CREATE POLICY iam_scoped_read ON pm_planning.planning_embeddings FOR SELECT USING(iam.scoped_project_access(project_id,false));
 CREATE POLICY iam_scoped_insert ON pm_planning.planning_embeddings FOR INSERT WITH CHECK(iam.scoped_project_access(project_id,true));
 CREATE POLICY iam_scoped_update ON pm_planning.planning_embeddings FOR UPDATE USING(iam.scoped_project_access(project_id,true)) WITH CHECK(iam.scoped_project_access(project_id,true));
 CREATE POLICY iam_scoped_delete ON pm_planning.planning_embeddings FOR DELETE USING(iam.scoped_project_access(project_id,true));
 END IF; END $guard$;
DO $guard$ BEGIN IF to_regclass('pm_planning.project_modes') IS NOT NULL THEN
 ALTER TABLE pm_planning.project_modes ENABLE ROW LEVEL SECURITY;
 ALTER TABLE pm_planning.project_modes FORCE ROW LEVEL SECURITY;
 CREATE POLICY iam_scoped_read ON pm_planning.project_modes FOR SELECT USING(iam.scoped_project_access(project_id,false));
 CREATE POLICY iam_scoped_insert ON pm_planning.project_modes FOR INSERT WITH CHECK(iam.scoped_project_access(project_id,true));
 CREATE POLICY iam_scoped_update ON pm_planning.project_modes FOR UPDATE USING(iam.scoped_project_access(project_id,true)) WITH CHECK(iam.scoped_project_access(project_id,true));
 CREATE POLICY iam_scoped_delete ON pm_planning.project_modes FOR DELETE USING(iam.scoped_project_access(project_id,true));
 END IF; END $guard$;
DO $guard$ BEGIN IF to_regclass('pm_planning.publications') IS NOT NULL THEN
 ALTER TABLE pm_planning.publications ENABLE ROW LEVEL SECURITY;
 ALTER TABLE pm_planning.publications FORCE ROW LEVEL SECURITY;
 CREATE POLICY iam_scoped_read ON pm_planning.publications FOR SELECT USING(iam.scoped_project_access(project_id,false));
 CREATE POLICY iam_scoped_insert ON pm_planning.publications FOR INSERT WITH CHECK(iam.scoped_project_access(project_id,true));
 CREATE POLICY iam_scoped_update ON pm_planning.publications FOR UPDATE USING(iam.scoped_project_access(project_id,true)) WITH CHECK(iam.scoped_project_access(project_id,true));
 CREATE POLICY iam_scoped_delete ON pm_planning.publications FOR DELETE USING(iam.scoped_project_access(project_id,true));
 END IF; END $guard$;
DO $guard$ BEGIN IF to_regclass('pm_planning.recon_decisions') IS NOT NULL THEN
 ALTER TABLE pm_planning.recon_decisions ENABLE ROW LEVEL SECURITY;
 ALTER TABLE pm_planning.recon_decisions FORCE ROW LEVEL SECURITY;
 CREATE POLICY iam_scoped_read ON pm_planning.recon_decisions FOR SELECT USING(EXISTS(SELECT 1 FROM pm_planning.recon_findings p WHERE p.id=recon_decisions.finding_id));
 CREATE POLICY iam_scoped_insert ON pm_planning.recon_decisions FOR INSERT WITH CHECK(EXISTS(SELECT 1 FROM pm_planning.recon_findings scope_parent_0 WHERE scope_parent_0.id=recon_decisions.finding_id AND EXISTS(SELECT 1 FROM pm_planning.recon_runs scope_parent_1 WHERE scope_parent_1.id=scope_parent_0.run_id AND iam.scoped_project_access(scope_parent_1.project_id,true))));
 CREATE POLICY iam_scoped_update ON pm_planning.recon_decisions FOR UPDATE USING(EXISTS(SELECT 1 FROM pm_planning.recon_findings scope_parent_0 WHERE scope_parent_0.id=recon_decisions.finding_id AND EXISTS(SELECT 1 FROM pm_planning.recon_runs scope_parent_1 WHERE scope_parent_1.id=scope_parent_0.run_id AND iam.scoped_project_access(scope_parent_1.project_id,true)))) WITH CHECK(EXISTS(SELECT 1 FROM pm_planning.recon_findings scope_parent_0 WHERE scope_parent_0.id=recon_decisions.finding_id AND EXISTS(SELECT 1 FROM pm_planning.recon_runs scope_parent_1 WHERE scope_parent_1.id=scope_parent_0.run_id AND iam.scoped_project_access(scope_parent_1.project_id,true))));
 CREATE POLICY iam_scoped_delete ON pm_planning.recon_decisions FOR DELETE USING(EXISTS(SELECT 1 FROM pm_planning.recon_findings scope_parent_0 WHERE scope_parent_0.id=recon_decisions.finding_id AND EXISTS(SELECT 1 FROM pm_planning.recon_runs scope_parent_1 WHERE scope_parent_1.id=scope_parent_0.run_id AND iam.scoped_project_access(scope_parent_1.project_id,true))));
 END IF; END $guard$;
DO $guard$ BEGIN IF to_regclass('pm_planning.recon_fact_cache') IS NOT NULL THEN
 ALTER TABLE pm_planning.recon_fact_cache ENABLE ROW LEVEL SECURITY;
 ALTER TABLE pm_planning.recon_fact_cache FORCE ROW LEVEL SECURITY;
 CREATE POLICY iam_scoped_read ON pm_planning.recon_fact_cache FOR SELECT USING(iam.scoped_project_access(project_id,false));
 CREATE POLICY iam_scoped_insert ON pm_planning.recon_fact_cache FOR INSERT WITH CHECK(iam.scoped_project_access(project_id,true));
 CREATE POLICY iam_scoped_update ON pm_planning.recon_fact_cache FOR UPDATE USING(iam.scoped_project_access(project_id,true)) WITH CHECK(iam.scoped_project_access(project_id,true));
 CREATE POLICY iam_scoped_delete ON pm_planning.recon_fact_cache FOR DELETE USING(iam.scoped_project_access(project_id,true));
 END IF; END $guard$;
DO $guard$ BEGIN IF to_regclass('pm_planning.recon_findings') IS NOT NULL THEN
 ALTER TABLE pm_planning.recon_findings ENABLE ROW LEVEL SECURITY;
 ALTER TABLE pm_planning.recon_findings FORCE ROW LEVEL SECURITY;
 CREATE POLICY iam_scoped_read ON pm_planning.recon_findings FOR SELECT USING(EXISTS(SELECT 1 FROM pm_planning.recon_runs p WHERE p.id=recon_findings.run_id));
 CREATE POLICY iam_scoped_insert ON pm_planning.recon_findings FOR INSERT WITH CHECK(EXISTS(SELECT 1 FROM pm_planning.recon_runs scope_parent_0 WHERE scope_parent_0.id=recon_findings.run_id AND iam.scoped_project_access(scope_parent_0.project_id,true)));
 CREATE POLICY iam_scoped_update ON pm_planning.recon_findings FOR UPDATE USING(EXISTS(SELECT 1 FROM pm_planning.recon_runs scope_parent_0 WHERE scope_parent_0.id=recon_findings.run_id AND iam.scoped_project_access(scope_parent_0.project_id,true))) WITH CHECK(EXISTS(SELECT 1 FROM pm_planning.recon_runs scope_parent_0 WHERE scope_parent_0.id=recon_findings.run_id AND iam.scoped_project_access(scope_parent_0.project_id,true)));
 CREATE POLICY iam_scoped_delete ON pm_planning.recon_findings FOR DELETE USING(EXISTS(SELECT 1 FROM pm_planning.recon_runs scope_parent_0 WHERE scope_parent_0.id=recon_findings.run_id AND iam.scoped_project_access(scope_parent_0.project_id,true)));
 END IF; END $guard$;
DO $guard$ BEGIN IF to_regclass('pm_planning.recon_ignored') IS NOT NULL THEN
 ALTER TABLE pm_planning.recon_ignored ENABLE ROW LEVEL SECURITY;
 ALTER TABLE pm_planning.recon_ignored FORCE ROW LEVEL SECURITY;
 CREATE POLICY iam_scoped_read ON pm_planning.recon_ignored FOR SELECT USING(iam.scoped_project_access(project_id,false));
 CREATE POLICY iam_scoped_insert ON pm_planning.recon_ignored FOR INSERT WITH CHECK(iam.scoped_project_access(project_id,true));
 CREATE POLICY iam_scoped_update ON pm_planning.recon_ignored FOR UPDATE USING(iam.scoped_project_access(project_id,true)) WITH CHECK(iam.scoped_project_access(project_id,true));
 CREATE POLICY iam_scoped_delete ON pm_planning.recon_ignored FOR DELETE USING(iam.scoped_project_access(project_id,true));
 END IF; END $guard$;
DO $guard$ BEGIN IF to_regclass('pm_planning.recon_runs') IS NOT NULL THEN
 ALTER TABLE pm_planning.recon_runs ENABLE ROW LEVEL SECURITY;
 ALTER TABLE pm_planning.recon_runs FORCE ROW LEVEL SECURITY;
 CREATE POLICY iam_scoped_read ON pm_planning.recon_runs FOR SELECT USING(iam.scoped_project_access(project_id,false));
 CREATE POLICY iam_scoped_insert ON pm_planning.recon_runs FOR INSERT WITH CHECK(iam.scoped_project_access(project_id,true));
 CREATE POLICY iam_scoped_update ON pm_planning.recon_runs FOR UPDATE USING(iam.scoped_project_access(project_id,true)) WITH CHECK(iam.scoped_project_access(project_id,true));
 CREATE POLICY iam_scoped_delete ON pm_planning.recon_runs FOR DELETE USING(iam.scoped_project_access(project_id,true));
 END IF; END $guard$;
DO $guard$ BEGIN IF to_regclass('pm_planning.requirement_changes') IS NOT NULL THEN
 ALTER TABLE pm_planning.requirement_changes ENABLE ROW LEVEL SECURITY;
 ALTER TABLE pm_planning.requirement_changes FORCE ROW LEVEL SECURITY;
 CREATE POLICY iam_scoped_read ON pm_planning.requirement_changes FOR SELECT USING(iam.scoped_project_access(project_id,false));
 CREATE POLICY iam_scoped_insert ON pm_planning.requirement_changes FOR INSERT WITH CHECK(iam.scoped_project_access(project_id,true));
 CREATE POLICY iam_scoped_update ON pm_planning.requirement_changes FOR UPDATE USING(iam.scoped_project_access(project_id,true)) WITH CHECK(iam.scoped_project_access(project_id,true));
 CREATE POLICY iam_scoped_delete ON pm_planning.requirement_changes FOR DELETE USING(iam.scoped_project_access(project_id,true));
 END IF; END $guard$;
DO $guard$ BEGIN IF to_regclass('pm_planning.requirement_checkpoints') IS NOT NULL THEN
 ALTER TABLE pm_planning.requirement_checkpoints ENABLE ROW LEVEL SECURITY;
 ALTER TABLE pm_planning.requirement_checkpoints FORCE ROW LEVEL SECURITY;
 CREATE POLICY iam_scoped_read ON pm_planning.requirement_checkpoints FOR SELECT USING(iam.scoped_project_access(project_id,false));
 CREATE POLICY iam_scoped_insert ON pm_planning.requirement_checkpoints FOR INSERT WITH CHECK(iam.scoped_project_access(project_id,true));
 CREATE POLICY iam_scoped_update ON pm_planning.requirement_checkpoints FOR UPDATE USING(iam.scoped_project_access(project_id,true)) WITH CHECK(iam.scoped_project_access(project_id,true));
 CREATE POLICY iam_scoped_delete ON pm_planning.requirement_checkpoints FOR DELETE USING(iam.scoped_project_access(project_id,true));
 END IF; END $guard$;
DO $guard$ BEGIN IF to_regclass('pm_planning.requirement_registry') IS NOT NULL THEN
 ALTER TABLE pm_planning.requirement_registry ENABLE ROW LEVEL SECURITY;
 ALTER TABLE pm_planning.requirement_registry FORCE ROW LEVEL SECURITY;
 CREATE POLICY iam_scoped_read ON pm_planning.requirement_registry FOR SELECT USING(iam.scoped_project_access(project_id,false));
 CREATE POLICY iam_scoped_insert ON pm_planning.requirement_registry FOR INSERT WITH CHECK(iam.scoped_project_access(project_id,true));
 CREATE POLICY iam_scoped_update ON pm_planning.requirement_registry FOR UPDATE USING(iam.scoped_project_access(project_id,true)) WITH CHECK(iam.scoped_project_access(project_id,true));
 CREATE POLICY iam_scoped_delete ON pm_planning.requirement_registry FOR DELETE USING(iam.scoped_project_access(project_id,true));
 END IF; END $guard$;
DO $guard$ BEGIN IF to_regclass('pm_planning.stories') IS NOT NULL THEN
 ALTER TABLE pm_planning.stories ENABLE ROW LEVEL SECURITY;
 ALTER TABLE pm_planning.stories FORCE ROW LEVEL SECURITY;
 CREATE POLICY iam_scoped_read ON pm_planning.stories FOR SELECT USING(iam.scoped_project_access(project_id,false));
 CREATE POLICY iam_scoped_insert ON pm_planning.stories FOR INSERT WITH CHECK(iam.scoped_project_access(project_id,true));
 CREATE POLICY iam_scoped_update ON pm_planning.stories FOR UPDATE USING(iam.scoped_project_access(project_id,true)) WITH CHECK(iam.scoped_project_access(project_id,true));
 CREATE POLICY iam_scoped_delete ON pm_planning.stories FOR DELETE USING(iam.scoped_project_access(project_id,true));
 END IF; END $guard$;
DO $guard$ BEGIN IF to_regclass('pm_planning.story_approvals') IS NOT NULL THEN
 ALTER TABLE pm_planning.story_approvals ENABLE ROW LEVEL SECURITY;
 ALTER TABLE pm_planning.story_approvals FORCE ROW LEVEL SECURITY;
 CREATE POLICY iam_scoped_read ON pm_planning.story_approvals FOR SELECT USING(iam.scoped_project_access(project_id,false));
 CREATE POLICY iam_scoped_insert ON pm_planning.story_approvals FOR INSERT WITH CHECK(false);
 CREATE POLICY iam_scoped_update ON pm_planning.story_approvals FOR UPDATE USING(false) WITH CHECK(false);
 CREATE POLICY iam_scoped_delete ON pm_planning.story_approvals FOR DELETE USING(false);
 END IF; END $guard$;
DO $guard$ BEGIN IF to_regclass('pm_planning.story_plan_dependencies') IS NOT NULL THEN
 ALTER TABLE pm_planning.story_plan_dependencies ENABLE ROW LEVEL SECURITY;
 ALTER TABLE pm_planning.story_plan_dependencies FORCE ROW LEVEL SECURITY;
 CREATE POLICY iam_scoped_read ON pm_planning.story_plan_dependencies FOR SELECT USING(EXISTS(SELECT 1 FROM pm_planning.story_plans p WHERE p.id=story_plan_dependencies.plan_id));
 CREATE POLICY iam_scoped_insert ON pm_planning.story_plan_dependencies FOR INSERT WITH CHECK(EXISTS(SELECT 1 FROM pm_planning.story_plans scope_parent_0 WHERE scope_parent_0.id=story_plan_dependencies.plan_id AND iam.scoped_project_access(scope_parent_0.project_id,true)));
 CREATE POLICY iam_scoped_update ON pm_planning.story_plan_dependencies FOR UPDATE USING(EXISTS(SELECT 1 FROM pm_planning.story_plans scope_parent_0 WHERE scope_parent_0.id=story_plan_dependencies.plan_id AND iam.scoped_project_access(scope_parent_0.project_id,true))) WITH CHECK(EXISTS(SELECT 1 FROM pm_planning.story_plans scope_parent_0 WHERE scope_parent_0.id=story_plan_dependencies.plan_id AND iam.scoped_project_access(scope_parent_0.project_id,true)));
 CREATE POLICY iam_scoped_delete ON pm_planning.story_plan_dependencies FOR DELETE USING(EXISTS(SELECT 1 FROM pm_planning.story_plans scope_parent_0 WHERE scope_parent_0.id=story_plan_dependencies.plan_id AND iam.scoped_project_access(scope_parent_0.project_id,true)));
 END IF; END $guard$;
DO $guard$ BEGIN IF to_regclass('pm_planning.story_plan_items') IS NOT NULL THEN
 ALTER TABLE pm_planning.story_plan_items ENABLE ROW LEVEL SECURITY;
 ALTER TABLE pm_planning.story_plan_items FORCE ROW LEVEL SECURITY;
 CREATE POLICY iam_scoped_read ON pm_planning.story_plan_items FOR SELECT USING(iam.scoped_project_access(project_id,false));
 CREATE POLICY iam_scoped_insert ON pm_planning.story_plan_items FOR INSERT WITH CHECK(iam.scoped_project_access(project_id,true));
 CREATE POLICY iam_scoped_update ON pm_planning.story_plan_items FOR UPDATE USING(iam.scoped_project_access(project_id,true)) WITH CHECK(iam.scoped_project_access(project_id,true));
 CREATE POLICY iam_scoped_delete ON pm_planning.story_plan_items FOR DELETE USING(iam.scoped_project_access(project_id,true));
 END IF; END $guard$;
DO $guard$ BEGIN IF to_regclass('pm_planning.story_plans') IS NOT NULL THEN
 ALTER TABLE pm_planning.story_plans ENABLE ROW LEVEL SECURITY;
 ALTER TABLE pm_planning.story_plans FORCE ROW LEVEL SECURITY;
 CREATE POLICY iam_scoped_read ON pm_planning.story_plans FOR SELECT USING(iam.scoped_project_access(project_id,false));
 CREATE POLICY iam_scoped_insert ON pm_planning.story_plans FOR INSERT WITH CHECK(iam.scoped_project_access(project_id,true));
 CREATE POLICY iam_scoped_update ON pm_planning.story_plans FOR UPDATE USING(iam.scoped_project_access(project_id,true)) WITH CHECK(iam.scoped_project_access(project_id,true));
 CREATE POLICY iam_scoped_delete ON pm_planning.story_plans FOR DELETE USING(iam.scoped_project_access(project_id,true));
 END IF; END $guard$;
DO $guard$ BEGIN IF to_regclass('pm_planning.story_relations') IS NOT NULL THEN
 ALTER TABLE pm_planning.story_relations ENABLE ROW LEVEL SECURITY;
 ALTER TABLE pm_planning.story_relations FORCE ROW LEVEL SECURITY;
 CREATE POLICY iam_scoped_read ON pm_planning.story_relations FOR SELECT USING(iam.scoped_project_access(project_id,false));
 CREATE POLICY iam_scoped_insert ON pm_planning.story_relations FOR INSERT WITH CHECK(iam.scoped_project_access(project_id,true));
 CREATE POLICY iam_scoped_update ON pm_planning.story_relations FOR UPDATE USING(iam.scoped_project_access(project_id,true)) WITH CHECK(iam.scoped_project_access(project_id,true));
 CREATE POLICY iam_scoped_delete ON pm_planning.story_relations FOR DELETE USING(iam.scoped_project_access(project_id,true));
 END IF; END $guard$;
DO $guard$ BEGIN IF to_regclass('pm_planning.write_intents') IS NOT NULL THEN
 ALTER TABLE pm_planning.write_intents ENABLE ROW LEVEL SECURITY;
 ALTER TABLE pm_planning.write_intents FORCE ROW LEVEL SECURITY;
 CREATE POLICY iam_scoped_read ON pm_planning.write_intents FOR SELECT USING(iam.scoped_project_access(project_id,false));
 CREATE POLICY iam_scoped_insert ON pm_planning.write_intents FOR INSERT WITH CHECK(iam.scoped_project_access(project_id,true));
 CREATE POLICY iam_scoped_update ON pm_planning.write_intents FOR UPDATE USING(iam.scoped_project_access(project_id,true)) WITH CHECK(iam.scoped_project_access(project_id,true));
 CREATE POLICY iam_scoped_delete ON pm_planning.write_intents FOR DELETE USING(iam.scoped_project_access(project_id,true));
 END IF; END $guard$;
DO $guard$ BEGIN IF to_regclass('pm_proposal.batches') IS NOT NULL THEN
 ALTER TABLE pm_proposal.batches ENABLE ROW LEVEL SECURITY;
 ALTER TABLE pm_proposal.batches FORCE ROW LEVEL SECURITY;
 CREATE POLICY iam_scoped_read ON pm_proposal.batches FOR SELECT USING(false);
 CREATE POLICY iam_scoped_insert ON pm_proposal.batches FOR INSERT WITH CHECK(false);
 CREATE POLICY iam_scoped_update ON pm_proposal.batches FOR UPDATE USING(false) WITH CHECK(false);
 CREATE POLICY iam_scoped_delete ON pm_proposal.batches FOR DELETE USING(false);
 END IF; END $guard$;
DO $guard$ BEGIN IF to_regclass('pm_proposal.prompts') IS NOT NULL THEN
 ALTER TABLE pm_proposal.prompts ENABLE ROW LEVEL SECURITY;
 ALTER TABLE pm_proposal.prompts FORCE ROW LEVEL SECURITY;
 CREATE POLICY iam_scoped_read ON pm_proposal.prompts FOR SELECT USING(false);
 CREATE POLICY iam_scoped_insert ON pm_proposal.prompts FOR INSERT WITH CHECK(false);
 CREATE POLICY iam_scoped_update ON pm_proposal.prompts FOR UPDATE USING(false) WITH CHECK(false);
 CREATE POLICY iam_scoped_delete ON pm_proposal.prompts FOR DELETE USING(false);
 END IF; END $guard$;
DO $guard$ BEGIN IF to_regclass('pm_proposal.receipts') IS NOT NULL THEN
 ALTER TABLE pm_proposal.receipts ENABLE ROW LEVEL SECURITY;
 ALTER TABLE pm_proposal.receipts FORCE ROW LEVEL SECURITY;
 CREATE POLICY iam_scoped_read ON pm_proposal.receipts FOR SELECT USING(EXISTS(SELECT 1 FROM pm_proposal.runs p WHERE p.id=receipts.run));
 CREATE POLICY iam_scoped_insert ON pm_proposal.receipts FOR INSERT WITH CHECK(EXISTS(SELECT 1 FROM pm_proposal.runs scope_parent_0 WHERE scope_parent_0.id=receipts.run AND iam.scoped_project_access(scope_parent_0.project,true)));
 CREATE POLICY iam_scoped_update ON pm_proposal.receipts FOR UPDATE USING(EXISTS(SELECT 1 FROM pm_proposal.runs scope_parent_0 WHERE scope_parent_0.id=receipts.run AND iam.scoped_project_access(scope_parent_0.project,true))) WITH CHECK(EXISTS(SELECT 1 FROM pm_proposal.runs scope_parent_0 WHERE scope_parent_0.id=receipts.run AND iam.scoped_project_access(scope_parent_0.project,true)));
 CREATE POLICY iam_scoped_delete ON pm_proposal.receipts FOR DELETE USING(EXISTS(SELECT 1 FROM pm_proposal.runs scope_parent_0 WHERE scope_parent_0.id=receipts.run AND iam.scoped_project_access(scope_parent_0.project,true)));
 END IF; END $guard$;
DO $guard$ BEGIN IF to_regclass('pm_proposal.runs') IS NOT NULL THEN
 ALTER TABLE pm_proposal.runs ENABLE ROW LEVEL SECURITY;
 ALTER TABLE pm_proposal.runs FORCE ROW LEVEL SECURITY;
 CREATE POLICY iam_scoped_read ON pm_proposal.runs FOR SELECT USING(iam.scoped_project_access(project,false));
 CREATE POLICY iam_scoped_insert ON pm_proposal.runs FOR INSERT WITH CHECK(iam.scoped_project_access(project,true));
 CREATE POLICY iam_scoped_update ON pm_proposal.runs FOR UPDATE USING(iam.scoped_project_access(project,true)) WITH CHECK(iam.scoped_project_access(project,true));
 CREATE POLICY iam_scoped_delete ON pm_proposal.runs FOR DELETE USING(iam.scoped_project_access(project,true));
 END IF; END $guard$;
DO $guard$ BEGIN IF to_regclass('pm_workspace.app_config') IS NOT NULL THEN
 ALTER TABLE pm_workspace.app_config ENABLE ROW LEVEL SECURITY;
 ALTER TABLE pm_workspace.app_config FORCE ROW LEVEL SECURITY;
 CREATE POLICY iam_scoped_read ON pm_workspace.app_config FOR SELECT USING(false);
 CREATE POLICY iam_scoped_insert ON pm_workspace.app_config FOR INSERT WITH CHECK(false);
 CREATE POLICY iam_scoped_update ON pm_workspace.app_config FOR UPDATE USING(false) WITH CHECK(false);
 CREATE POLICY iam_scoped_delete ON pm_workspace.app_config FOR DELETE USING(false);
 END IF; END $guard$;
DO $guard$ BEGIN IF to_regclass('pm_workspace.artifact_answer_queue') IS NOT NULL THEN
 ALTER TABLE pm_workspace.artifact_answer_queue ENABLE ROW LEVEL SECURITY;
 ALTER TABLE pm_workspace.artifact_answer_queue FORCE ROW LEVEL SECURITY;
 CREATE POLICY iam_scoped_read ON pm_workspace.artifact_answer_queue FOR SELECT USING(iam.scoped_project_access(project,false));
 CREATE POLICY iam_scoped_insert ON pm_workspace.artifact_answer_queue FOR INSERT WITH CHECK(iam.scoped_project_access(project,true));
 CREATE POLICY iam_scoped_update ON pm_workspace.artifact_answer_queue FOR UPDATE USING(iam.scoped_project_access(project,true)) WITH CHECK(iam.scoped_project_access(project,true));
 CREATE POLICY iam_scoped_delete ON pm_workspace.artifact_answer_queue FOR DELETE USING(iam.scoped_project_access(project,true));
 END IF; END $guard$;
DO $guard$ BEGIN IF to_regclass('pm_workspace.connection_profiles') IS NOT NULL THEN
 ALTER TABLE pm_workspace.connection_profiles ENABLE ROW LEVEL SECURITY;
 ALTER TABLE pm_workspace.connection_profiles FORCE ROW LEVEL SECURITY;
 CREATE POLICY iam_scoped_read ON pm_workspace.connection_profiles FOR SELECT USING(iam.scoped_project_access(project,false));
 CREATE POLICY iam_scoped_insert ON pm_workspace.connection_profiles FOR INSERT WITH CHECK(iam.scoped_project_access(project,true));
 CREATE POLICY iam_scoped_update ON pm_workspace.connection_profiles FOR UPDATE USING(iam.scoped_project_access(project,true)) WITH CHECK(iam.scoped_project_access(project,true));
 CREATE POLICY iam_scoped_delete ON pm_workspace.connection_profiles FOR DELETE USING(iam.scoped_project_access(project,true));
 END IF; END $guard$;
DO $guard$ BEGIN IF to_regclass('pm_workspace.events') IS NOT NULL THEN
 ALTER TABLE pm_workspace.events ENABLE ROW LEVEL SECURITY;
 ALTER TABLE pm_workspace.events FORCE ROW LEVEL SECURITY;
 CREATE POLICY iam_scoped_read ON pm_workspace.events FOR SELECT USING(iam.scoped_project_access(project,false));
 CREATE POLICY iam_scoped_insert ON pm_workspace.events FOR INSERT WITH CHECK(iam.scoped_project_access(project,true));
 CREATE POLICY iam_scoped_update ON pm_workspace.events FOR UPDATE USING(iam.scoped_project_access(project,true)) WITH CHECK(iam.scoped_project_access(project,true));
 CREATE POLICY iam_scoped_delete ON pm_workspace.events FOR DELETE USING(iam.scoped_project_access(project,true));
 END IF; END $guard$;
DO $guard$ BEGIN IF to_regclass('pm_workspace.execution_controls') IS NOT NULL THEN
 ALTER TABLE pm_workspace.execution_controls ENABLE ROW LEVEL SECURITY;
 ALTER TABLE pm_workspace.execution_controls FORCE ROW LEVEL SECURITY;
 CREATE POLICY iam_scoped_read ON pm_workspace.execution_controls FOR SELECT USING(iam.scoped_project_access(project,false));
 CREATE POLICY iam_scoped_insert ON pm_workspace.execution_controls FOR INSERT WITH CHECK(iam.scoped_project_access(project,true));
 CREATE POLICY iam_scoped_update ON pm_workspace.execution_controls FOR UPDATE USING(iam.scoped_project_access(project,true)) WITH CHECK(iam.scoped_project_access(project,true));
 CREATE POLICY iam_scoped_delete ON pm_workspace.execution_controls FOR DELETE USING(iam.scoped_project_access(project,true));
 END IF; END $guard$;
DO $guard$ BEGIN IF to_regclass('pm_workspace.lifecycle_operations') IS NOT NULL THEN
 ALTER TABLE pm_workspace.lifecycle_operations ENABLE ROW LEVEL SECURITY;
 ALTER TABLE pm_workspace.lifecycle_operations FORCE ROW LEVEL SECURITY;
 CREATE POLICY iam_scoped_read ON pm_workspace.lifecycle_operations FOR SELECT USING(iam.scoped_project_access(project,false));
 CREATE POLICY iam_scoped_insert ON pm_workspace.lifecycle_operations FOR INSERT WITH CHECK(iam.scoped_project_access(project,true));
 CREATE POLICY iam_scoped_update ON pm_workspace.lifecycle_operations FOR UPDATE USING(iam.scoped_project_access(project,true)) WITH CHECK(iam.scoped_project_access(project,true));
 CREATE POLICY iam_scoped_delete ON pm_workspace.lifecycle_operations FOR DELETE USING(iam.scoped_project_access(project,true));
 END IF; END $guard$;
DO $guard$ BEGIN IF to_regclass('pm_workspace.package_links') IS NOT NULL THEN
 ALTER TABLE pm_workspace.package_links ENABLE ROW LEVEL SECURITY;
 ALTER TABLE pm_workspace.package_links FORCE ROW LEVEL SECURITY;
 CREATE POLICY iam_scoped_read ON pm_workspace.package_links FOR SELECT USING(iam.scoped_project_access(project,false));
 CREATE POLICY iam_scoped_insert ON pm_workspace.package_links FOR INSERT WITH CHECK(iam.scoped_project_access(project,true));
 CREATE POLICY iam_scoped_update ON pm_workspace.package_links FOR UPDATE USING(iam.scoped_project_access(project,true)) WITH CHECK(iam.scoped_project_access(project,true));
 CREATE POLICY iam_scoped_delete ON pm_workspace.package_links FOR DELETE USING(iam.scoped_project_access(project,true));
 END IF; END $guard$;
DO $guard$ BEGIN IF to_regclass('pm_workspace.passages') IS NOT NULL THEN
 ALTER TABLE pm_workspace.passages ENABLE ROW LEVEL SECURITY;
 ALTER TABLE pm_workspace.passages FORCE ROW LEVEL SECURITY;
 CREATE POLICY iam_scoped_read ON pm_workspace.passages FOR SELECT USING(iam.scoped_project_access(project,false));
 CREATE POLICY iam_scoped_insert ON pm_workspace.passages FOR INSERT WITH CHECK(iam.scoped_project_access(project,true));
 CREATE POLICY iam_scoped_update ON pm_workspace.passages FOR UPDATE USING(iam.scoped_project_access(project,true)) WITH CHECK(iam.scoped_project_access(project,true));
 CREATE POLICY iam_scoped_delete ON pm_workspace.passages FOR DELETE USING(iam.scoped_project_access(project,true));
 END IF; END $guard$;
DO $guard$ BEGIN IF to_regclass('pm_workspace.sessions') IS NOT NULL THEN
 ALTER TABLE pm_workspace.sessions ENABLE ROW LEVEL SECURITY;
 ALTER TABLE pm_workspace.sessions FORCE ROW LEVEL SECURITY;
 CREATE POLICY iam_scoped_read ON pm_workspace.sessions FOR SELECT USING(false);
 CREATE POLICY iam_scoped_insert ON pm_workspace.sessions FOR INSERT WITH CHECK(false);
 CREATE POLICY iam_scoped_update ON pm_workspace.sessions FOR UPDATE USING(false) WITH CHECK(false);
 CREATE POLICY iam_scoped_delete ON pm_workspace.sessions FOR DELETE USING(false);
 END IF; END $guard$;
DO $guard$ BEGIN IF to_regclass('pm_workspace.trace_install') IS NOT NULL THEN
 ALTER TABLE pm_workspace.trace_install ENABLE ROW LEVEL SECURITY;
 ALTER TABLE pm_workspace.trace_install FORCE ROW LEVEL SECURITY;
 CREATE POLICY iam_scoped_read ON pm_workspace.trace_install FOR SELECT USING(false);
 CREATE POLICY iam_scoped_insert ON pm_workspace.trace_install FOR INSERT WITH CHECK(false);
 CREATE POLICY iam_scoped_update ON pm_workspace.trace_install FOR UPDATE USING(false) WITH CHECK(false);
 CREATE POLICY iam_scoped_delete ON pm_workspace.trace_install FOR DELETE USING(false);
 END IF; END $guard$;
DO $guard$ BEGIN IF to_regclass('pm_workspace.trace_outbox') IS NOT NULL THEN
 ALTER TABLE pm_workspace.trace_outbox ENABLE ROW LEVEL SECURITY;
 ALTER TABLE pm_workspace.trace_outbox FORCE ROW LEVEL SECURITY;
 CREATE POLICY iam_scoped_read ON pm_workspace.trace_outbox FOR SELECT USING(false);
 CREATE POLICY iam_scoped_insert ON pm_workspace.trace_outbox FOR INSERT WITH CHECK(false);
 CREATE POLICY iam_scoped_update ON pm_workspace.trace_outbox FOR UPDATE USING(false) WITH CHECK(false);
 CREATE POLICY iam_scoped_delete ON pm_workspace.trace_outbox FOR DELETE USING(false);
 END IF; END $guard$;
DO $guard$ BEGIN IF to_regclass('pm_workspace.users') IS NOT NULL THEN
 ALTER TABLE pm_workspace.users ENABLE ROW LEVEL SECURITY;
 ALTER TABLE pm_workspace.users FORCE ROW LEVEL SECURITY;
 CREATE POLICY iam_scoped_read ON pm_workspace.users FOR SELECT USING(false);
 CREATE POLICY iam_scoped_insert ON pm_workspace.users FOR INSERT WITH CHECK(false);
 CREATE POLICY iam_scoped_update ON pm_workspace.users FOR UPDATE USING(false) WITH CHECK(false);
 CREATE POLICY iam_scoped_delete ON pm_workspace.users FOR DELETE USING(false);
 END IF; END $guard$;
-- All legacy definer functions are revoked from ordinary runtime users. Re-grant
-- only individually reviewed bounded replacements; invoker views keep RLS active.
DO $guard$ DECLARE f record; BEGIN
 FOR f IN SELECT p.oid::regprocedure AS signature FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
 WHERE n.nspname IN ('journey','pm_workspace','pm_live','pm_planning','pm_proposal') AND p.prosecdef
 LOOP EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f.signature);
 END LOOP;
END $guard$;
COMMIT;
