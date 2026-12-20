-- Apply after planning-v2/schema.sql and IAM relation isolation.
BEGIN;
DO $$
DECLARE relation_name text;
BEGIN
 FOREACH relation_name IN ARRAY ARRAY['revisions','write_intents','request_keys'] LOOP
  IF to_regclass('pm_proposal.'||relation_name) IS NULL THEN CONTINUE; END IF;
  EXECUTE format('ALTER TABLE pm_proposal.%I ENABLE ROW LEVEL SECURITY',relation_name);
  EXECUTE format('ALTER TABLE pm_proposal.%I FORCE ROW LEVEL SECURITY',relation_name);
  EXECUTE format('DROP POLICY IF EXISTS iam_scoped_read ON pm_proposal.%I',relation_name);
  EXECUTE format('DROP POLICY IF EXISTS iam_scoped_insert ON pm_proposal.%I',relation_name);
  EXECUTE format('DROP POLICY IF EXISTS iam_scoped_update ON pm_proposal.%I',relation_name);
  IF to_regprocedure('iam.normal_operation_allowed()') IS NOT NULL THEN
   EXECUTE format('DROP POLICY IF EXISTS iam_maintenance ON pm_proposal.%I',relation_name);
   EXECUTE format('CREATE POLICY iam_maintenance ON pm_proposal.%I AS RESTRICTIVE TO iam_application,iam_worker USING(iam.normal_operation_allowed()) WITH CHECK(iam.normal_operation_allowed())',relation_name);
  END IF;
  IF relation_name='request_keys' THEN
   EXECUTE format('CREATE POLICY iam_scoped_read ON pm_proposal.%I FOR SELECT USING(iam.scoped_project_access(project,false))',relation_name);
   EXECUTE format('CREATE POLICY iam_scoped_insert ON pm_proposal.%I FOR INSERT WITH CHECK(iam.scoped_project_access(project,true))',relation_name);
   EXECUTE format('CREATE POLICY iam_scoped_update ON pm_proposal.%I FOR UPDATE USING(iam.scoped_project_access(project,true)) WITH CHECK(iam.scoped_project_access(project,true))',relation_name);
  ELSE
   EXECUTE format('CREATE POLICY iam_scoped_read ON pm_proposal.%I FOR SELECT USING(EXISTS(SELECT 1 FROM pm_proposal.runs p WHERE p.id=run_id AND iam.scoped_project_access(p.project,false)))',relation_name);
   EXECUTE format('CREATE POLICY iam_scoped_insert ON pm_proposal.%I FOR INSERT WITH CHECK(EXISTS(SELECT 1 FROM pm_proposal.runs p WHERE p.id=run_id AND iam.scoped_project_access(p.project,true)))',relation_name);
   IF relation_name='write_intents' THEN
    EXECUTE format('CREATE POLICY iam_scoped_update ON pm_proposal.%I FOR UPDATE USING(EXISTS(SELECT 1 FROM pm_proposal.runs p WHERE p.id=run_id AND iam.scoped_project_access(p.project,true))) WITH CHECK(EXISTS(SELECT 1 FROM pm_proposal.runs p WHERE p.id=run_id AND iam.scoped_project_access(p.project,true)))',relation_name);
   END IF;
  END IF;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='iam_application') THEN
   EXECUTE format('GRANT USAGE ON SCHEMA pm_proposal TO iam_application,iam_worker');
   EXECUTE format('GRANT SELECT,INSERT ON pm_proposal.%I TO iam_application,iam_worker',relation_name);
   IF relation_name<>'revisions' THEN EXECUTE format('GRANT UPDATE ON pm_proposal.%I TO iam_application,iam_worker',relation_name); END IF;
  END IF;
  -- Preserve the installation's explicitly trusted lifecycle-worker policy.
  -- Do not introduce a service bypass on installations that lack that policy.
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='autopm_p3_reviewer') AND
     EXISTS(SELECT 1 FROM pg_policies WHERE schemaname='pm_proposal' AND tablename='runs' AND policyname='iam_service_autopm_p3_reviewer') THEN
   EXECUTE format('DROP POLICY IF EXISTS iam_service_autopm_p3_reviewer ON pm_proposal.%I',relation_name);
   EXECUTE format('CREATE POLICY iam_service_autopm_p3_reviewer ON pm_proposal.%I TO autopm_p3_reviewer USING(true) WITH CHECK(true)',relation_name);
  END IF;
 END LOOP;
END $$;
COMMIT;
