CREATE SCHEMA IF NOT EXISTS pm_context;
-- Immutable payloads and dependency edges; mutable heads contain freshness only.
CREATE TABLE IF NOT EXISTS pm_context.versions (
 project text NOT NULL, id text NOT NULL, kind text NOT NULL,
 owner text NOT NULL, payload jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(project,id)
);
CREATE TABLE IF NOT EXISTS pm_context.heads (
 project text NOT NULL, key text NOT NULL, version text NOT NULL,
 stale boolean NOT NULL DEFAULT false, PRIMARY KEY(project,key),
 FOREIGN KEY(project,version) REFERENCES pm_context.versions(project,id)
);
CREATE TABLE IF NOT EXISTS pm_context.edges (
 project text NOT NULL, dependent text NOT NULL, dependency text NOT NULL,
 PRIMARY KEY(project,dependent,dependency),
 FOREIGN KEY(project,dependent) REFERENCES pm_context.versions(project,id),
 FOREIGN KEY(project,dependency) REFERENCES pm_context.versions(project,id)
);
CREATE INDEX IF NOT EXISTS context_reverse_edges ON pm_context.edges(project,dependency);
CREATE TABLE IF NOT EXISTS pm_context.refresh_queue (
 project text NOT NULL, key text NOT NULL, requested_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(project,key)
);

DO $migration$
DECLARE role_name text; table_name text;
BEGIN
 FOREACH role_name IN ARRAY ARRAY['autopm_p3_reviewer','iam_application','iam_worker'] LOOP
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=role_name) THEN
   EXECUTE format('GRANT USAGE ON SCHEMA pm_context TO %I',role_name);
   EXECUTE format('GRANT SELECT,INSERT ON pm_context.versions,pm_context.edges TO %I',role_name);
   EXECUTE format('GRANT SELECT,INSERT,UPDATE ON pm_context.heads TO %I',role_name);
   EXECUTE format('GRANT SELECT,INSERT,UPDATE,DELETE ON pm_context.refresh_queue TO %I',role_name);
  END IF;
 END LOOP;
 IF to_regprocedure('iam.scoped_project_access(uuid,boolean)') IS NOT NULL THEN
  FOREACH table_name IN ARRAY ARRAY['versions','heads','edges','refresh_queue'] LOOP
   EXECUTE format('ALTER TABLE pm_context.%I ENABLE ROW LEVEL SECURITY',table_name);
   EXECUTE format('DROP POLICY IF EXISTS context_read ON pm_context.%I',table_name);
   EXECUTE format('DROP POLICY IF EXISTS context_write ON pm_context.%I',table_name);
   EXECUTE format('CREATE POLICY context_read ON pm_context.%I FOR SELECT USING(iam.scoped_project_access(CASE WHEN project ~ ''^[a-f0-9-]{36}$'' THEN project::uuid END,false))',table_name);
   EXECUTE format('CREATE POLICY context_write ON pm_context.%I FOR ALL USING(iam.scoped_project_access(CASE WHEN project ~ ''^[a-f0-9-]{36}$'' THEN project::uuid END,true)) WITH CHECK(iam.scoped_project_access(CASE WHEN project ~ ''^[a-f0-9-]{36}$'' THEN project::uuid END,true))',table_name);
  END LOOP;
 END IF;
END $migration$;
