-- Apply with the deployment migration identity, never from a web request.
BEGIN;
CREATE SCHEMA IF NOT EXISTS pm_prompts;
CREATE TABLE pm_prompts.heads(
 project_id uuid NOT NULL REFERENCES pm_workspace.features(id),key text NOT NULL,
 version integer NOT NULL DEFAULT 0,draft integer,active integer,system_revision integer,active_fingerprint text,active_test uuid,
 PRIMARY KEY(project_id,key));
CREATE TABLE pm_prompts.revisions(
 project_id uuid NOT NULL REFERENCES pm_workspace.features(id),key text NOT NULL,revision integer NOT NULL,
 instructions text CHECK(length(instructions) BETWEEN 1 AND 6000),author text NOT NULL,
 compatibility text NOT NULL,release_id text,created_at timestamptz NOT NULL DEFAULT now(),purged_at timestamptz,
 PRIMARY KEY(project_id,key,revision));
CREATE TABLE pm_prompts.testers(
 project_id uuid NOT NULL REFERENCES pm_workspace.features(id),actor text NOT NULL,
 assigned_by text NOT NULL,created_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(project_id,actor));
CREATE TABLE pm_prompts.tests(
 id uuid PRIMARY KEY,project_id uuid NOT NULL REFERENCES pm_workspace.features(id),key text NOT NULL,revision integer NOT NULL,
 tester text NOT NULL,fingerprint text NOT NULL,evidence_hash text NOT NULL,scope_hash text NOT NULL,
 status text NOT NULL CHECK(status IN ('running','passed','failed')),started_at timestamptz NOT NULL DEFAULT now(),
 finished_at timestamptz,expires_at timestamptz,wall_ms bigint NOT NULL DEFAULT 0,reserved_ms bigint NOT NULL,
 summary jsonb NOT NULL DEFAULT '{}',preview_work_package_id bigint);
CREATE UNIQUE INDEX prompt_suite_one_running ON pm_prompts.tests(project_id) WHERE status='running';
CREATE TABLE pm_prompts.audit(
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,project_id uuid NOT NULL REFERENCES pm_workspace.features(id),
 key text NOT NULL,actor text NOT NULL,action text NOT NULL,detail jsonb NOT NULL,created_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE pm_prompts.operations(
 project_id uuid NOT NULL REFERENCES pm_workspace.features(id),operation_id text NOT NULL,key text NOT NULL,
 configuration jsonb NOT NULL,provenance jsonb NOT NULL,created_at timestamptz NOT NULL DEFAULT now(),
 state text NOT NULL DEFAULT 'queued' CHECK(state IN ('queued','running','succeeded','blocked')),result jsonb,error_code text,owner_token uuid,
 predecessor_id text,successor_id text,reuse_result jsonb,reuse_context_hash text,admitted_context_hash text,
 PRIMARY KEY(project_id,operation_id,key));
CREATE TABLE pm_prompts.policy(
 project_id uuid PRIMARY KEY REFERENCES pm_workspace.features(id),starts_per_hour integer NOT NULL DEFAULT 5 CHECK(starts_per_hour BETWEEN 1 AND 100),
 daily_wall_ms bigint NOT NULL DEFAULT 14400000 CHECK(daily_wall_ms>0),retention_days integer NOT NULL DEFAULT 90 CHECK(retention_days>0),
 suite_reservation_ms bigint NOT NULL DEFAULT 600000 CHECK(suite_reservation_ms BETWEEN 60000 AND 86400000));
CREATE TABLE pm_prompts.self_approval(project_id uuid PRIMARY KEY REFERENCES pm_workspace.features(id),enabled boolean NOT NULL DEFAULT false,approved_by text NOT NULL,updated_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE pm_prompts.baselines(fingerprint text PRIMARY KEY,key text NOT NULL,test_id uuid NOT NULL REFERENCES pm_prompts.tests(id),qualified_by text NOT NULL,qualified_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE pm_prompts.system_revisions(key text NOT NULL,revision integer NOT NULL,instructions text CHECK(length(instructions) BETWEEN 1 AND 6000),author text NOT NULL,compatibility text NOT NULL,release_id text,created_at timestamptz NOT NULL DEFAULT now(),purged_at timestamptz,PRIMARY KEY(key,revision));
CREATE TABLE pm_prompts.system_heads(key text PRIMARY KEY,version integer NOT NULL DEFAULT 0,draft integer,active integer);
CREATE TABLE pm_prompts.system_audit(id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,key text NOT NULL,actor text NOT NULL,action text NOT NULL,detail jsonb NOT NULL,created_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE pm_prompts.contract_changes(
 key text NOT NULL,release_id text NOT NULL,from_release text NOT NULL,
 from_descriptor jsonb NOT NULL,to_descriptor jsonb NOT NULL,
 classification text NOT NULL CHECK(classification IN ('patch','compatibility-affecting')),
 reason text NOT NULL,author text NOT NULL,reviewer text,review_mode text NOT NULL DEFAULT 'independent' CHECK(review_mode IN ('independent','administrator-self')),
 created_at timestamptz NOT NULL DEFAULT now(),reviewed_at timestamptz,staged_at timestamptz,
 grace_days integer CHECK(grace_days BETWEEN 1 AND 90),grace_deadline timestamptz,models jsonb,
 PRIMARY KEY(key,release_id),CHECK(reviewer IS DISTINCT FROM author OR review_mode='administrator-self'),CHECK((reviewer IS NULL)=(reviewed_at IS NULL)),
 CHECK(staged_at IS NULL OR reviewer IS NOT NULL AND grace_deadline IS NOT NULL AND models IS NOT NULL));
CREATE TABLE pm_prompts.withdrawals(
 key text NOT NULL,release_id text NOT NULL,reason text NOT NULL,replacement text NOT NULL,
 deadline timestamptz NOT NULL,actor text NOT NULL,PRIMARY KEY(key,release_id),CHECK(release_id<>replacement));
CREATE TABLE pm_prompts.revalidation_requests(
 project_id uuid NOT NULL REFERENCES pm_workspace.features(id),key text NOT NULL,target_release text NOT NULL,
 requested_by text NOT NULL,automatic boolean NOT NULL DEFAULT false,created_at timestamptz NOT NULL DEFAULT now(),
 state text NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','prepared','activated')),revision integer,
 PRIMARY KEY(project_id,key,target_release),FOREIGN KEY(key,target_release) REFERENCES pm_prompts.contract_changes(key,release_id));
ALTER TABLE pm_prompts.policy ADD COLUMN revalidations_per_hour integer NOT NULL DEFAULT 1 CHECK(revalidations_per_hour BETWEEN 1 AND 5);
CREATE FUNCTION pm_prompts.immutable_contract_declaration() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF TG_OP='DELETE' OR (NEW.key,NEW.release_id,NEW.from_release,NEW.from_descriptor,NEW.to_descriptor,NEW.classification,NEW.reason,NEW.author,NEW.created_at)
 IS DISTINCT FROM (OLD.key,OLD.release_id,OLD.from_release,OLD.from_descriptor,OLD.to_descriptor,OLD.classification,OLD.reason,OLD.author,OLD.created_at)
 OR OLD.reviewer IS NOT NULL AND (NEW.reviewer,NEW.reviewed_at,NEW.review_mode) IS DISTINCT FROM (OLD.reviewer,OLD.reviewed_at,OLD.review_mode) AND NOT(OLD.review_mode='administrator-self' AND OLD.staged_at IS NULL AND NEW.review_mode='independent' AND NEW.reviewer<>NEW.author)
 OR OLD.staged_at IS NOT NULL AND (NEW.staged_at,NEW.grace_days,NEW.grace_deadline,NEW.models) IS DISTINCT FROM (OLD.staged_at,OLD.grace_days,OLD.grace_deadline,OLD.models)
 THEN RAISE EXCEPTION 'Reviewed prompt declarations are immutable'; END IF;RETURN NEW;
END $$;
CREATE TRIGGER contract_declaration_immutable BEFORE UPDATE OR DELETE ON pm_prompts.contract_changes FOR EACH ROW EXECUTE FUNCTION pm_prompts.immutable_contract_declaration();
ALTER TABLE pm_prompts.tests ADD COLUMN target_scope text NOT NULL DEFAULT 'project' CHECK(target_scope IN ('project','system','built-in'));
CREATE FUNCTION pm_prompts.immutable_revision() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='DELETE' OR TG_OP='UPDATE' AND (NEW.project_id,NEW.key,NEW.revision,NEW.author,NEW.compatibility,NEW.release_id,NEW.created_at) IS DISTINCT FROM (OLD.project_id,OLD.key,OLD.revision,OLD.author,OLD.compatibility,OLD.release_id,OLD.created_at) THEN RAISE EXCEPTION 'Prompt revisions are immutable'; END IF;
 IF NEW.instructions IS DISTINCT FROM OLD.instructions AND NOT(NEW.instructions IS NULL AND NEW.purged_at IS NOT NULL) THEN RAISE EXCEPTION 'Prompt text can only be purged'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER prompt_revision_immutable BEFORE UPDATE OR DELETE ON pm_prompts.revisions FOR EACH ROW EXECUTE FUNCTION pm_prompts.immutable_revision();
CREATE FUNCTION pm_prompts.immutable_system_revision() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'System prompt revisions are immutable'; END IF;
 IF (NEW.key,NEW.revision,NEW.author,NEW.compatibility,NEW.release_id,NEW.created_at) IS DISTINCT FROM (OLD.key,OLD.revision,OLD.author,OLD.compatibility,OLD.release_id,OLD.created_at) OR NEW.instructions IS DISTINCT FROM OLD.instructions AND NOT(NEW.instructions IS NULL AND NEW.purged_at IS NOT NULL) THEN RAISE EXCEPTION 'System prompt revisions are immutable'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER system_prompt_revision_immutable BEFORE UPDATE OR DELETE ON pm_prompts.system_revisions FOR EACH ROW EXECUTE FUNCTION pm_prompts.immutable_system_revision();
CREATE FUNCTION pm_prompts.immutable_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'Prompt audit is append-only'; END $$;
CREATE TRIGGER prompt_audit_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON pm_prompts.audit FOR EACH STATEMENT EXECUTE FUNCTION pm_prompts.immutable_audit();
CREATE TRIGGER system_prompt_audit_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON pm_prompts.system_audit FOR EACH STATEMENT EXECUTE FUNCTION pm_prompts.immutable_audit();
REVOKE ALL ON SCHEMA pm_prompts FROM PUBLIC;
REVOKE ALL ON ALL TABLES IN SCHEMA pm_prompts FROM PUBLIC;
CREATE FUNCTION pm_prompts.tester_current_access(project uuid,actor text) RETURNS boolean LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 IF nullif(current_setting('iam.actor_id',true),'') IS NOT NULL THEN
  IF current_setting('iam.project_id',true) IS DISTINCT FROM project::text OR NOT iam.scoped_project_access(project,true) THEN RETURN false; END IF;
 END IF;
 IF to_regclass('iam.role_assignments') IS NOT NULL THEN
  RETURN EXISTS(SELECT 1 FROM pm_workspace.users u JOIN iam.role_assignments a ON a.user_id=u.identity_id JOIN pm_workspace.features p ON p.id=project
   WHERE u.identity_id::text=actor AND u.enabled AND u.lifecycle='active' AND NOT u.protected_recovery AND a.revoked_at IS NULL AND a.workspace_id=p.workspace_id
   AND a.role IN ('project_manager','contributor','approver','viewer') AND (a.scope='workspace' OR a.scope='project' AND a.project_id=project));
 END IF;
 RETURN EXISTS(SELECT 1 FROM pm_workspace.users u WHERE u.login=actor AND u.enabled);
END $$;
REVOKE ALL ON FUNCTION pm_prompts.tester_current_access(uuid,text) FROM PUBLIC;
CREATE FUNCTION pm_prompts.can_self_approve(project uuid,actor text) RETURNS boolean LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 IF nullif(current_setting('iam.actor_id',true),'') IS NOT NULL AND current_setting('iam.actor_id',true)<>actor THEN RETURN false; END IF;
 IF to_regclass('iam.role_assignments') IS NOT NULL THEN
  RETURN EXISTS(SELECT 1 FROM pm_workspace.users u JOIN iam.role_assignments a ON a.user_id=u.identity_id JOIN pm_workspace.features p ON p.id=project
   WHERE u.identity_id::text=actor AND u.enabled AND u.lifecycle='active' AND u.identity_type='human' AND NOT u.protected_recovery AND a.revoked_at IS NULL
   AND (a.scope='platform' AND a.role='administrator' OR a.role='project_manager' AND a.workspace_id=p.workspace_id AND (a.scope='workspace' OR a.scope='project' AND a.project_id=project)));
 END IF;
 RETURN EXISTS(SELECT 1 FROM pm_workspace.users u WHERE u.login=actor AND u.enabled AND u.role='admin');
END $$;
REVOKE ALL ON FUNCTION pm_prompts.can_self_approve(uuid,text) FROM PUBLIC;

DO $migration$
DECLARE role_name text;table_name text;
BEGIN
 FOREACH role_name IN ARRAY ARRAY['autopm_p3_reviewer'] LOOP
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=role_name) THEN
   EXECUTE format('GRANT USAGE ON SCHEMA pm_prompts TO %I',role_name);
   EXECUTE format('GRANT SELECT,INSERT,UPDATE,DELETE ON ALL TABLES IN SCHEMA pm_prompts TO %I',role_name);
   EXECUTE format('GRANT USAGE ON ALL SEQUENCES IN SCHEMA pm_prompts TO %I',role_name);
   EXECUTE format('GRANT EXECUTE ON FUNCTION pm_prompts.tester_current_access(uuid,text) TO %I',role_name);
   EXECUTE format('GRANT EXECUTE ON FUNCTION pm_prompts.can_self_approve(uuid,text) TO %I',role_name);
  END IF;
 END LOOP;
 IF to_regprocedure('iam.scoped_project_access(uuid,boolean)') IS NOT NULL THEN
  ALTER TABLE pm_prompts.baselines ENABLE ROW LEVEL SECURITY;
  CREATE POLICY baseline_qualification_read ON pm_prompts.baselines FOR SELECT USING(true);
  ALTER TABLE pm_prompts.system_revisions ENABLE ROW LEVEL SECURITY;
  CREATE POLICY inherited_system_read ON pm_prompts.system_revisions FOR SELECT USING(EXISTS(SELECT 1 FROM pm_workspace.features p WHERE p.id::text=current_setting('iam.project_id',true) AND iam.scoped_project_access(p.id,false)) AND (
   EXISTS(SELECT 1 FROM pm_prompts.system_heads h WHERE h.key=system_revisions.key AND h.active=system_revisions.revision)
   OR EXISTS(SELECT 1 FROM pm_prompts.heads h WHERE h.project_id::text=current_setting('iam.project_id',true) AND h.key=system_revisions.key AND h.system_revision=system_revisions.revision)
   OR EXISTS(SELECT 1 FROM pm_prompts.system_heads h JOIN pm_prompts.testers t ON t.project_id::text=current_setting('iam.project_id',true) AND t.actor=current_setting('iam.actor_id',true) WHERE h.key=system_revisions.key AND h.draft=system_revisions.revision)));
  ALTER TABLE pm_prompts.system_heads ENABLE ROW LEVEL SECURITY;
  ALTER TABLE pm_prompts.system_audit ENABLE ROW LEVEL SECURITY;
  CREATE POLICY inherited_system_head_read ON pm_prompts.system_heads FOR SELECT USING(EXISTS(SELECT 1 FROM pm_workspace.features p WHERE p.id::text=current_setting('iam.project_id',true) AND iam.scoped_project_access(p.id,false)));
  FOREACH table_name IN ARRAY ARRAY['contract_changes','withdrawals'] LOOP
   EXECUTE format('ALTER TABLE pm_prompts.%I ENABLE ROW LEVEL SECURITY',table_name);
   EXECUTE format('CREATE POLICY contract_metadata_read ON pm_prompts.%I FOR SELECT USING(EXISTS(SELECT 1 FROM pm_workspace.features p WHERE p.id::text=current_setting(''iam.project_id'',true) AND iam.scoped_project_access(p.id,false)))',table_name);
  END LOOP;
  FOREACH table_name IN ARRAY ARRAY['heads','revisions','testers','tests','audit','operations','policy','revalidation_requests','self_approval'] LOOP
   EXECUTE format('ALTER TABLE pm_prompts.%I ENABLE ROW LEVEL SECURITY',table_name);
   EXECUTE format('CREATE POLICY scoped_read ON pm_prompts.%I FOR SELECT USING(iam.scoped_project_access(project_id,false))',table_name);
   EXECUTE format('CREATE POLICY scoped_insert ON pm_prompts.%I FOR INSERT WITH CHECK(iam.scoped_project_access(project_id,true))',table_name);
   EXECUTE format('CREATE POLICY scoped_update ON pm_prompts.%I FOR UPDATE USING(iam.scoped_project_access(project_id,true)) WITH CHECK(iam.scoped_project_access(project_id,true))',table_name);
  END LOOP;
  FOREACH role_name IN ARRAY ARRAY['iam_application','iam_worker'] LOOP
   IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=role_name) THEN
    EXECUTE format('GRANT USAGE ON SCHEMA pm_prompts TO %I',role_name);
    EXECUTE format('GRANT SELECT ON ALL TABLES IN SCHEMA pm_prompts TO %I',role_name);
    EXECUTE format('GRANT INSERT,UPDATE ON pm_prompts.self_approval,pm_prompts.heads,pm_prompts.revisions,pm_prompts.tests,pm_prompts.operations,pm_prompts.revalidation_requests TO %I',role_name);
    EXECUTE format('GRANT INSERT ON pm_prompts.audit TO %I',role_name);
    EXECUTE format('GRANT INSERT,UPDATE,DELETE ON pm_prompts.testers TO %I',role_name);
    EXECUTE format('GRANT USAGE ON ALL SEQUENCES IN SCHEMA pm_prompts TO %I',role_name);
    EXECUTE format('GRANT EXECUTE ON FUNCTION pm_prompts.tester_current_access(uuid,text) TO %I',role_name);
   EXECUTE format('GRANT EXECUTE ON FUNCTION pm_prompts.can_self_approve(uuid,text) TO %I',role_name);
   END IF;
  END LOOP;
  CREATE POLICY scoped_delete_testers ON pm_prompts.testers FOR DELETE USING(iam.scoped_project_access(project_id,true));
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='autopm_p3_reviewer') THEN
   FOREACH table_name IN ARRAY ARRAY['heads','revisions','testers','tests','audit','operations','policy','baselines','system_heads','system_revisions','system_audit','contract_changes','withdrawals','revalidation_requests','self_approval'] LOOP
    EXECUTE format('CREATE POLICY trusted_service ON pm_prompts.%I TO autopm_p3_reviewer USING(true) WITH CHECK(true)',table_name);
   END LOOP;
  END IF;
 END IF;
END $migration$;
COMMIT;
