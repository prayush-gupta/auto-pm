-- Keep row-level project isolation while evaluating request authorization once
-- per statement. A correlated authorization call otherwise runs for every event
-- or activity row and can starve the shared HTTP connection pool.
BEGIN;
DO $migration$
DECLARE relation text;
BEGIN
 FOR relation IN SELECT unnest(ARRAY['events','activities','actions']) LOOP
  EXECUTE format($policy$
   ALTER POLICY iam_scoped_read ON pm_live.%I USING (
    project_id = (SELECT nullif(current_setting('iam.project_id',true),'')::uuid)
    AND (SELECT iam.scoped_project_access(
     nullif(current_setting('iam.project_id',true),'')::uuid,false))
   )
  $policy$,relation);
  EXECUTE format($policy$
   ALTER POLICY iam_maintenance ON pm_live.%I
    USING ((SELECT iam.normal_operation_allowed()))
    WITH CHECK ((SELECT iam.normal_operation_allowed()))
  $policy$,relation);
 END LOOP;
END $migration$;
COMMIT;
