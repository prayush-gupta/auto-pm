BEGIN;
DO $$ DECLARE relation record; service text; BEGIN
 FOR relation IN SELECT n.nspname,c.relname FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
 WHERE n.nspname IN ('journey','pm_workspace','pm_planning','pm_proposal','pm_live') AND c.relkind IN ('r','p') AND c.relrowsecurity
 AND c.relname NOT IN ('users','sessions') LOOP
  FOREACH service IN ARRAY ARRAY['autopm_p3_reviewer','autopm_p3_agent','autopm_model_broker'] LOOP
   IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=service) THEN
    IF NOT EXISTS(SELECT 1 FROM pg_policies WHERE schemaname=relation.nspname AND tablename=relation.relname AND policyname='iam_service_'||service) THEN
     EXECUTE format('CREATE POLICY %I ON %I.%I TO %I USING(true) WITH CHECK(true)','iam_service_'||service,relation.nspname,relation.relname,service);
    END IF;
   END IF;
  END LOOP;
 END LOOP;
 -- Restore the existing service-only definer entry points previously disabled
 -- for the deferred blanket execution-authority migration. No PUBLIC grants.
 FOR relation IN SELECT p.oid::regprocedure AS signature FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
 WHERE n.nspname IN ('journey','pm_workspace','pm_planning','pm_proposal','pm_live') AND p.prosecdef LOOP
  FOREACH service IN ARRAY ARRAY['autopm_p3_reviewer','autopm_p3_agent','autopm_model_broker'] LOOP
   IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=service) THEN EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO %I',relation.signature,service); END IF;
  END LOOP;
 END LOOP;
END $$;
COMMIT;
