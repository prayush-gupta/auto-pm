BEGIN;
DO $$ BEGIN IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rag_model_scheduler') THEN CREATE ROLE rag_model_scheduler NOLOGIN NOSUPERUSER NOBYPASSRLS; END IF; END $$;
GRANT USAGE ON SCHEMA rag,pm_planning TO rag_model_scheduler;
GRANT SELECT,UPDATE(lease_until) ON pm_planning.model_lanes TO rag_model_scheduler;
CREATE POLICY rag_scheduler_read ON pm_planning.model_lanes FOR SELECT TO rag_model_scheduler USING(true);
-- UPDATE permission permits row locking, but the policy prohibits data changes.
CREATE POLICY rag_scheduler_lock ON pm_planning.model_lanes FOR UPDATE TO rag_model_scheduler USING(true) WITH CHECK(false);
CREATE FUNCTION rag.try_model_admission() RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE states text[];
BEGIN
 SELECT array_agg(state) INTO states FROM (SELECT state FROM pm_planning.model_lanes WHERE lane_id=ANY(ARRAY['local','local-2','local-3','local-4']) ORDER BY lane_id FOR UPDATE NOWAIT) locked;
 RETURN cardinality(states)>0 AND NOT EXISTS(SELECT 1 FROM unnest(states) value WHERE value<>'idle');
EXCEPTION WHEN lock_not_available THEN RETURN false;
END $$;
GRANT CREATE ON SCHEMA rag TO rag_model_scheduler;
ALTER FUNCTION rag.try_model_admission() OWNER TO rag_model_scheduler;
REVOKE CREATE ON SCHEMA rag FROM rag_model_scheduler;
REVOKE ALL ON FUNCTION rag.try_model_admission() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION rag.try_model_admission() TO iam_provisioner;
COMMIT;
