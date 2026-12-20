BEGIN;
GRANT SELECT ON iam.control_state TO iam_application,iam_worker,iam_authority;
CREATE POLICY iam_runtime_control_read ON iam.control_state FOR SELECT TO iam_application,iam_worker,iam_authority USING(true);
CREATE FUNCTION iam.normal_operation_allowed() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT EXISTS(SELECT 1 FROM iam.control_state WHERE id=1 AND maintenance=false)
$$;
GRANT CREATE ON SCHEMA iam TO iam_authority;
ALTER FUNCTION iam.normal_operation_allowed() OWNER TO iam_authority;
REVOKE CREATE ON SCHEMA iam FROM iam_authority;
REVOKE ALL ON FUNCTION iam.normal_operation_allowed() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION iam.normal_operation_allowed() TO iam_application,iam_worker;
DO $$ DECLARE t record; BEGIN
 FOR t IN SELECT schemaname,tablename FROM pg_tables
 WHERE schemaname IN ('journey','pm_workspace','pm_planning','pm_proposal','pm_live') LOOP
  EXECUTE format('CREATE POLICY iam_maintenance ON %I.%I AS RESTRICTIVE TO iam_application,iam_worker USING(iam.normal_operation_allowed()) WITH CHECK(iam.normal_operation_allowed())',t.schemaname,t.tablename);
 END LOOP;
END $$;
COMMIT;
