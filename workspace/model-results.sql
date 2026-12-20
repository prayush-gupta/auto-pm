BEGIN;
SELECT pg_advisory_xact_lock(hashtext('autopm.model-results.migration'));
DO $$ BEGIN
 IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='autopm_model_broker') THEN
  CREATE ROLE autopm_model_broker LOGIN;
 END IF;
END $$;
ALTER TABLE pm_planning.operations
 ADD COLUMN IF NOT EXISTS inference_actor text,
 ADD COLUMN IF NOT EXISTS resumed_by text,
 ADD COLUMN IF NOT EXISTS resume_reason text,
 ADD COLUMN IF NOT EXISTS resumed_at timestamptz;
CREATE UNIQUE INDEX IF NOT EXISTS llm_calls_result_scope ON pm_planning.llm_calls(call_key,operation_id);
CREATE TABLE IF NOT EXISTS pm_planning.llm_results (
 call_key text PRIMARY KEY,
 operation_id uuid NOT NULL REFERENCES pm_planning.operations(id),
 result jsonb NOT NULL,
 created_at timestamptz NOT NULL,
 expires_at timestamptz NOT NULL CHECK (expires_at>=created_at),
 FOREIGN KEY (call_key,operation_id) REFERENCES pm_planning.llm_calls(call_key,operation_id)
);
CREATE INDEX IF NOT EXISTS llm_results_expiry ON pm_planning.llm_results(expires_at);
REVOKE ALL ON pm_planning.llm_results FROM PUBLIC,autopm_p3_reviewer,autopm_p3_agent;
GRANT USAGE ON SCHEMA pm_planning TO autopm_model_broker;
GRANT SELECT,INSERT,UPDATE ON pm_planning.operations,pm_planning.llm_calls TO autopm_model_broker;
GRANT SELECT,UPDATE ON pm_planning.model_lanes TO autopm_model_broker;
GRANT SELECT,INSERT,DELETE ON pm_planning.llm_results TO autopm_model_broker;
COMMIT;
