BEGIN;
ALTER TABLE pm_reporting.current_data ADD COLUMN IF NOT EXISTS native_generation bigint;
CREATE TABLE IF NOT EXISTS pm_reporting.operations(
 id uuid PRIMARY KEY,project_id uuid NOT NULL REFERENCES pm_workspace.features(id),report_id uuid,
 kind text NOT NULL CHECK(kind IN ('create','sync','mutate','render')),actor text NOT NULL,initiator text NOT NULL,
 request_key text NOT NULL,request_hash text NOT NULL,request jsonb NOT NULL,owner uuid NOT NULL,
 expected jsonb NOT NULL,external_request jsonb,external_result jsonb,result jsonb,result_bytes bigint NOT NULL DEFAULT 0,error text,
 state text NOT NULL CHECK(state IN ('running','reconcile','completed','superseded','failed','expired')),
 lease_until timestamptz NOT NULL,created_at timestamptz NOT NULL DEFAULT now(),finished_at timestamptz,
 UNIQUE(project_id,kind,request_key)
);
CREATE UNIQUE INDEX IF NOT EXISTS reporting_one_project_operation ON pm_reporting.operations(project_id)
 WHERE state IN ('running','reconcile');
ALTER TABLE pm_reporting.operations ENABLE ROW LEVEL SECURITY;
ALTER TABLE pm_reporting.operations FORCE ROW LEVEL SECURITY;
CREATE POLICY reporting_members ON pm_reporting.operations TO iam_application,iam_worker
 USING(pm_reporting.member(project_id)) WITH CHECK(pm_reporting.member(project_id));
CREATE POLICY reporting_refresh ON pm_reporting.operations TO autopm_reporting_refresh
 USING(kind='sync' AND actor='scheduler') WITH CHECK(kind='sync' AND actor='scheduler' AND report_id IS NULL);
GRANT SELECT,INSERT,UPDATE ON pm_reporting.operations TO iam_application,iam_worker,autopm_reporting_refresh;
-- The refresh role must see only the existence of another project's active
-- operation, never its report input, actor payload or preview bytes.
CREATE POLICY reporting_operation_gate ON pm_reporting.operations TO iam_authority USING(true) WITH CHECK(true);
GRANT SELECT(id,project_id,kind,state,lease_until),UPDATE(state,error,finished_at) ON pm_reporting.operations TO iam_authority;
CREATE FUNCTION pm_reporting.active_operation(project uuid) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE active uuid;
BEGIN
 IF NOT (pg_has_role(coalesce(nullif(current_setting('role',true),'none'),session_user::text)::name,'autopm_reporting_refresh','MEMBER')
  OR coalesce(pm_reporting.member(project),false)) THEN
  RAISE EXCEPTION 'Reporting project access required';
 END IF;
 UPDATE pm_reporting.operations SET state='superseded',error='Render lease expired',finished_at=now(),result=NULL,external_result=NULL,result_bytes=0
  WHERE project_id=project AND kind='render' AND state='running' AND lease_until<=now();
 SELECT id INTO active FROM pm_reporting.operations WHERE project_id=project AND state IN ('running','reconcile') LIMIT 1;
 RETURN active;
END $$;
GRANT CREATE ON SCHEMA pm_reporting TO iam_authority;
ALTER FUNCTION pm_reporting.active_operation(uuid) OWNER TO iam_authority;
REVOKE CREATE ON SCHEMA pm_reporting FROM iam_authority;
REVOKE ALL ON FUNCTION pm_reporting.active_operation(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION pm_reporting.active_operation(uuid) TO iam_application,iam_worker,autopm_reporting_refresh;
GRANT SELECT(finished_at),UPDATE(result,external_result,result_bytes,expected,request,external_request) ON pm_reporting.operations TO iam_authority;
CREATE FUNCTION pm_reporting.expire_previews(project uuid) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE expired integer;
BEGIN
 IF NOT (pg_has_role(coalesce(nullif(current_setting('role',true),'none'),session_user::text)::name,'autopm_reporting_refresh','MEMBER')
  OR coalesce(pm_reporting.member(project),false)) THEN
  RAISE EXCEPTION 'Reporting project access required';
 END IF;
 WITH batch AS (SELECT id FROM pm_reporting.operations WHERE project_id=project AND kind='render'
  AND state IN ('completed','failed','superseded') AND finished_at<now()-interval '30 minutes' ORDER BY finished_at LIMIT 2 FOR UPDATE SKIP LOCKED)
 UPDATE pm_reporting.operations SET state='expired',result=NULL,external_result=NULL,result_bytes=0,expected='{}',request='{}',external_request=NULL
  WHERE id IN (SELECT id FROM batch);
 GET DIAGNOSTICS expired=ROW_COUNT;
 RETURN expired;
END $$;
GRANT CREATE ON SCHEMA pm_reporting TO iam_authority;
ALTER FUNCTION pm_reporting.expire_previews(uuid) OWNER TO iam_authority;
REVOKE CREATE ON SCHEMA pm_reporting FROM iam_authority;
REVOKE ALL ON FUNCTION pm_reporting.expire_previews(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION pm_reporting.expire_previews(uuid) TO iam_application,iam_worker,autopm_reporting_refresh;
COMMIT;
