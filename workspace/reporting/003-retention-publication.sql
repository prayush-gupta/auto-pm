BEGIN;
ALTER TABLE pm_reporting.publications ADD COLUMN IF NOT EXISTS request_hash text;
ALTER TABLE pm_reporting.publications ADD COLUMN IF NOT EXISTS payload jsonb;
ALTER TABLE pm_reporting.publications ADD COLUMN IF NOT EXISTS owner uuid;
ALTER TABLE pm_reporting.publications ADD COLUMN IF NOT EXISTS lease_until timestamptz;
ALTER TABLE pm_reporting.publications ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT now();
GRANT SELECT,UPDATE ON pm_reporting.publications TO iam_authority;
-- Terminal receipts keep replay results, never frozen source/design inputs.
UPDATE pm_reporting.operations SET request='{}',expected='{}',external_request=NULL,external_result=NULL
 WHERE state='completed';
CREATE OR REPLACE FUNCTION pm_reporting.expire_previews(project uuid) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE expired integer;
BEGIN
 IF NOT (pg_has_role(coalesce(nullif(current_setting('role',true),'none'),session_user::text)::name,'autopm_reporting_refresh','MEMBER')
  OR coalesce(pm_reporting.member(project),false)) THEN
  RAISE EXCEPTION 'Reporting project access required';
 END IF;
 -- Failed/interrupted writes retain reconciliation inputs for at most one day.
 -- Expired operation IDs remain tombstones: they cannot dispatch again.
 UPDATE pm_reporting.operations SET state='expired',result=NULL,external_result=NULL,result_bytes=0,expected='{}',request='{}',external_request=NULL,error=NULL
 WHERE project_id=project AND
 ((kind='render' AND ((state='running' AND lease_until<=now()) OR (state IN ('completed','failed','superseded') AND finished_at<now()-interval '30 minutes')))
 OR state='superseded'
 OR (state='failed' AND finished_at<now()-interval '24 hours')
 OR (state IN ('running','reconcile') AND lease_until<now()-interval '24 hours'));
 GET DIAGNOSTICS expired=ROW_COUNT;
 UPDATE pm_reporting.publications SET payload=NULL,error=NULL
 WHERE project_id=project AND payload IS NOT NULL AND (state='published' OR (created_at<now()-interval '24 hours' AND (lease_until IS NULL OR lease_until<now())));
 RETURN expired;
END $$;
GRANT CREATE ON SCHEMA pm_reporting TO iam_authority;
ALTER FUNCTION pm_reporting.expire_previews(uuid) OWNER TO iam_authority;
REVOKE CREATE ON SCHEMA pm_reporting FROM iam_authority;
REVOKE ALL ON FUNCTION pm_reporting.expire_previews(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION pm_reporting.expire_previews(uuid) TO iam_application,iam_worker,autopm_reporting_refresh;
DROP POLICY IF EXISTS reporting_publication_cleanup ON pm_reporting.publications;
CREATE POLICY reporting_publication_cleanup ON pm_reporting.publications TO iam_authority USING(true) WITH CHECK(true);
COMMIT;
