BEGIN;
CREATE SCHEMA IF NOT EXISTS pm_reporting;
CREATE TABLE IF NOT EXISTS pm_reporting.current_data(
 project_id uuid PRIMARY KEY REFERENCES pm_workspace.features(id), rows jsonb NOT NULL DEFAULT '[]', mapping jsonb NOT NULL DEFAULT '{}',
 refreshed_at timestamptz, attempted_at timestamptz, next_due timestamptz NOT NULL DEFAULT now(), error text, generation bigint NOT NULL DEFAULT 0
);
ALTER TABLE pm_reporting.current_data ADD COLUMN IF NOT EXISTS policy jsonb NOT NULL DEFAULT '{}';
CREATE TABLE IF NOT EXISTS pm_reporting.reports(
 id uuid PRIMARY KEY, project_id uuid NOT NULL REFERENCES pm_workspace.features(id), engine_id bigint NOT NULL,
 title text NOT NULL, plan jsonb NOT NULL DEFAULT '{"version":1,"theme":"light","slides":[]}', revision bigint NOT NULL DEFAULT 1,
 recovery jsonb, provenance jsonb, updated_at timestamptz NOT NULL DEFAULT now(), UNIQUE(project_id,engine_id)
);
CREATE TABLE IF NOT EXISTS pm_reporting.checkpoints(
 id uuid PRIMARY KEY, project_id uuid NOT NULL REFERENCES pm_workspace.features(id), report_id uuid NOT NULL REFERENCES pm_reporting.reports(id),
 name text NOT NULL CHECK(length(name) BETWEEN 1 AND 160), author text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
 design jsonb NOT NULL, plan jsonb NOT NULL, design_token text NOT NULL
);
CREATE TABLE IF NOT EXISTS pm_reporting.publications(
 operation_id uuid PRIMARY KEY, project_id uuid NOT NULL REFERENCES pm_workspace.features(id), report_id uuid NOT NULL REFERENCES pm_reporting.reports(id),
 document_id uuid NOT NULL, state text NOT NULL DEFAULT 'reserved', published_at timestamptz, design_token text NOT NULL, error text
);
CREATE OR REPLACE FUNCTION pm_reporting.immutable_checkpoint() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'Reporting checkpoints are immutable'; END $$;
DROP TRIGGER IF EXISTS immutable_checkpoint ON pm_reporting.checkpoints;
CREATE TRIGGER immutable_checkpoint BEFORE UPDATE OR DELETE ON pm_reporting.checkpoints FOR EACH ROW EXECUTE FUNCTION pm_reporting.immutable_checkpoint();
-- Reporting deliberately has one entitlement, independent of business role actions.
-- The existing IAM evaluator and workflow policies remain unchanged elsewhere.
CREATE OR REPLACE FUNCTION pm_reporting.member(project uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT current_setting('iam.operation',true)='reporting.use'
 AND project::text=current_setting('iam.project_id',true)
 AND iam.normal_operation_allowed()
 AND EXISTS(SELECT 1 FROM pm_workspace.features p
 JOIN iam.role_assignments a ON a.project_id=p.id AND a.workspace_id=p.workspace_id AND a.scope='project'
 JOIN pm_workspace.users u ON u.identity_id=a.user_id
 JOIN iam.sessions s ON s.user_id=u.identity_id
 JOIN iam.provider_links l ON l.user_id=u.identity_id AND l.issuer=s.issuer AND l.subject=s.subject
 WHERE p.id=project AND p.workspace_id::text=current_setting('iam.workspace_id',true)
 AND u.identity_id::text=current_setting('iam.actor_id',true) AND u.lifecycle='active' AND u.enabled AND NOT u.protected_recovery
 AND a.revoked_at IS NULL AND l.enabled AND s.id::text=current_setting('iam.session_id',true)
 AND s.revoked_at IS NULL AND s.expires_at>statement_timestamp()
 AND (s.authentication_method='local' OR s.verified_at>statement_timestamp()-interval '60 seconds'));
$$;
-- Match the existing IAM authority pattern: a non-login, non-bypass owner
-- with explicit SELECT policies, independent of the deployment migration login.
GRANT SELECT(enabled) ON pm_workspace.users TO iam_authority;
GRANT USAGE,CREATE ON SCHEMA pm_reporting TO iam_authority;
ALTER FUNCTION pm_reporting.member(uuid) OWNER TO iam_authority;
REVOKE CREATE ON SCHEMA pm_reporting FROM iam_authority;
REVOKE ALL ON FUNCTION pm_reporting.member(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION pm_reporting.member(uuid) TO iam_application,iam_worker;
DROP POLICY IF EXISTS reporting_project_metadata ON pm_workspace.features;
CREATE POLICY reporting_project_metadata ON pm_workspace.features FOR SELECT TO iam_application,iam_worker
 USING(current_setting('iam.operation',true)='reporting.use' AND pm_reporting.member(id));
DO $$ DECLARE relation text; role_name text; BEGIN
 FOREACH relation IN ARRAY ARRAY['current_data','reports','checkpoints','publications'] LOOP
  EXECUTE format('ALTER TABLE pm_reporting.%I ENABLE ROW LEVEL SECURITY',relation);
  EXECUTE format('ALTER TABLE pm_reporting.%I FORCE ROW LEVEL SECURITY',relation);
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='iam_application') THEN
   EXECUTE format('DROP POLICY IF EXISTS reporting_members ON pm_reporting.%I',relation);
   -- reporting.use is deliberate for all reporting actions: every project member may author.
   EXECUTE format('CREATE POLICY reporting_members ON pm_reporting.%I TO iam_application,iam_worker USING(pm_reporting.member(project_id)) WITH CHECK(pm_reporting.member(project_id))',relation);
  END IF;
 END LOOP;
 FOREACH role_name IN ARRAY ARRAY['iam_application','iam_worker','autopm_p3_reviewer'] LOOP
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=role_name) THEN
   EXECUTE format('GRANT USAGE ON SCHEMA pm_reporting TO %I',role_name);
   EXECUTE format('GRANT SELECT,INSERT,UPDATE,DELETE ON pm_reporting.current_data,pm_reporting.reports,pm_reporting.publications TO %I',role_name);
   EXECUTE format('GRANT SELECT,INSERT ON pm_reporting.checkpoints TO %I',role_name);
  END IF;
 END LOOP;
END $$;
-- Dedicated new refresh role has no access to reports/history/publications or tracker writes.
DO $$ BEGIN IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='autopm_reporting_refresh') THEN CREATE ROLE autopm_reporting_refresh NOLOGIN; END IF; END $$;
CREATE OR REPLACE VIEW pm_reporting.source_bindings WITH (security_barrier=true) AS
 SELECT p.id, coalesce(p.content->'openProject'->>'id',p.content->'settings'->>'openProjectId') AS tracker_project,
 coalesce(nullif(d.policy,'{}'::jsonb),p.content->'reportingPolicy','{}'::jsonb) AS policy FROM pm_workspace.features p LEFT JOIN pm_reporting.current_data d ON d.project_id=p.id;
-- This view also must not depend on a superuser migration owner to bypass RLS.
DO $$ BEGIN IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='autopm_reporting_source') THEN CREATE ROLE autopm_reporting_source NOLOGIN NOSUPERUSER NOBYPASSRLS; END IF; END $$;
GRANT USAGE ON SCHEMA pm_workspace,pm_reporting TO autopm_reporting_source;
GRANT SELECT(id,content) ON pm_workspace.features TO autopm_reporting_source;
GRANT SELECT(project_id,policy) ON pm_reporting.current_data TO autopm_reporting_source;
DROP POLICY IF EXISTS reporting_source_projects ON pm_workspace.features;
CREATE POLICY reporting_source_projects ON pm_workspace.features FOR SELECT TO autopm_reporting_source USING(true);
DROP POLICY IF EXISTS reporting_source_policy ON pm_reporting.current_data;
CREATE POLICY reporting_source_policy ON pm_reporting.current_data FOR SELECT TO autopm_reporting_source USING(true);
GRANT CREATE ON SCHEMA pm_reporting TO autopm_reporting_source;
ALTER VIEW pm_reporting.source_bindings OWNER TO autopm_reporting_source;
REVOKE CREATE ON SCHEMA pm_reporting FROM autopm_reporting_source;
GRANT USAGE ON SCHEMA pm_reporting TO autopm_reporting_refresh;
GRANT SELECT ON pm_reporting.source_bindings TO autopm_reporting_refresh;
GRANT SELECT,INSERT,UPDATE ON pm_reporting.current_data TO autopm_reporting_refresh;
DROP POLICY IF EXISTS reporting_refresh ON pm_reporting.current_data;
CREATE POLICY reporting_refresh ON pm_reporting.current_data TO autopm_reporting_refresh USING(true) WITH CHECK(true);
COMMIT;
