-- Apply once after 068. One namespace for Project and Feature receipts.
-- No grant to enumerate Feature receipts or to mutate the reservation ledger.
BEGIN;
LOCK TABLE pm_workspace.project_foundations,pm_workspace.tracker_package_owners IN SHARE ROW EXCLUSIVE MODE;
ALTER TABLE pm_workspace.project_repositories ADD COLUMN registration_id uuid NOT NULL DEFAULT gen_random_uuid();
CREATE FUNCTION pm_workspace.renew_repository_registration() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
 NEW.registration_id=gen_random_uuid();
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION pm_workspace.renew_repository_registration() FROM PUBLIC;
CREATE TRIGGER foundation_repository_registration BEFORE UPDATE ON pm_workspace.project_repositories
 FOR EACH ROW EXECUTE FUNCTION pm_workspace.renew_repository_registration();

CREATE TABLE pm_workspace.foundation_package_claims(
 instance text NOT NULL, wp_id bigint NOT NULL,
 owner_kind text NOT NULL CHECK(owner_kind IN ('project','feature')),
 owner_id uuid NOT NULL, work_id text NOT NULL,
 PRIMARY KEY(instance,wp_id)
);
CREATE UNIQUE INDEX foundation_task_receipt_once ON pm_workspace.foundation_package_claims(owner_id,work_id)
 WHERE owner_kind='project';
REVOKE ALL ON pm_workspace.foundation_package_claims FROM PUBLIC;
INSERT INTO pm_workspace.foundation_package_claims
 SELECT instance,wp_id,'feature',feature_id,'' FROM pm_workspace.tracker_package_owners;
DO $preflight$
BEGIN
 IF EXISTS (SELECT FROM pm_workspace.project_foundations f
  CROSS JOIN LATERAL jsonb_array_elements(f.state->'work') w
  WHERE w->'publication'->>'trackerId' IS NOT NULL
   AND w->>'projectId' IS DISTINCT FROM f.project_id::text) THEN
  RAISE EXCEPTION 'Foreign Project receipt' USING ERRCODE='23514';
 END IF;
END $preflight$;
-- A duplicate in populated data aborts the entire upgrade. Never pick a winner.
INSERT INTO pm_workspace.foundation_package_claims
 SELECT 'local-openproject',(w->'publication'->>'trackerId')::bigint,'project',f.project_id,w->>'id'
 FROM pm_workspace.project_foundations f CROSS JOIN LATERAL jsonb_array_elements(f.state->'work') w
 WHERE w->'publication'->>'trackerId' IS NOT NULL;

CREATE FUNCTION pm_workspace.claim_foundation_package() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE w jsonb; wp bigint;
BEGIN
 IF TG_TABLE_NAME='tracker_package_owners' THEN
  INSERT INTO pm_workspace.foundation_package_claims VALUES(NEW.instance,NEW.wp_id,'feature',NEW.feature_id,'')
   ON CONFLICT(instance,wp_id) DO NOTHING;
  IF NOT FOUND AND NOT EXISTS(SELECT FROM pm_workspace.foundation_package_claims
    WHERE instance=NEW.instance AND wp_id=NEW.wp_id AND owner_kind='feature' AND owner_id=NEW.feature_id) THEN
   RAISE EXCEPTION 'Work package already reserved' USING ERRCODE='23514';
  END IF;
 ELSE
  FOR w IN SELECT value FROM jsonb_array_elements(NEW.state->'work') LOOP
   wp=(w->'publication'->>'trackerId')::bigint;
   IF wp IS NULL THEN CONTINUE; END IF;
   IF w->>'projectId' IS DISTINCT FROM NEW.project_id::text THEN
    RAISE EXCEPTION 'Foreign Project receipt' USING ERRCODE='23514';
   END IF;
   INSERT INTO pm_workspace.foundation_package_claims VALUES('local-openproject',wp,'project',NEW.project_id,w->>'id')
    ON CONFLICT(instance,wp_id) DO NOTHING;
   IF NOT FOUND AND NOT EXISTS(SELECT FROM pm_workspace.foundation_package_claims
     WHERE instance='local-openproject' AND wp_id=wp AND owner_kind='project' AND owner_id=NEW.project_id AND work_id=w->>'id') THEN
    RAISE EXCEPTION 'Work package already reserved' USING ERRCODE='23514';
   END IF;
  END LOOP;
 END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION pm_workspace.claim_foundation_package() FROM PUBLIC;
CREATE TRIGGER foundation_feature_receipt AFTER INSERT OR UPDATE ON pm_workspace.tracker_package_owners
 FOR EACH ROW EXECUTE FUNCTION pm_workspace.claim_foundation_package();
CREATE TRIGGER foundation_project_receipt AFTER INSERT OR UPDATE OF state ON pm_workspace.project_foundations
 FOR EACH ROW EXECUTE FUNCTION pm_workspace.claim_foundation_package();
COMMIT;
