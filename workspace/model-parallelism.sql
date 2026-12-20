BEGIN;
SELECT pg_advisory_xact_lock(hashtext('autopm.model-broker.migration'));
-- Bounded slots share one endpoint admission gate; every call retains its own fence.
INSERT INTO pm_planning.model_lanes(lane_id,endpoint_key)
SELECT 'local-'||n,'windows-ollama-slot-'||n FROM generate_series(2,4) n
ON CONFLICT(lane_id) DO NOTHING;
COMMIT;
