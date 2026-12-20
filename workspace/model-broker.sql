BEGIN;
SELECT pg_advisory_xact_lock(hashtext('autopm.model-broker.migration'));
SELECT coalesce(obj_description(to_regnamespace('pm_planning'),'pg_namespace')='autopm-model-broker-v1',false) AS already_applied \gset
\if :already_applied
SELECT 'model-broker-v1 already applied';
\else
CREATE SCHEMA pm_planning;
CREATE TABLE pm_planning.operations (
 id uuid PRIMARY KEY,
 project_id uuid REFERENCES pm_workspace.features(id),
 parent_id uuid REFERENCES pm_planning.operations(id),
 kind text NOT NULL,
 idempotency_key text NOT NULL UNIQUE,
 request_hash text NOT NULL CHECK (request_hash ~ '^[0-9a-f]{64}$'),
 status text NOT NULL CHECK (status IN ('queued','running','succeeded','needs_retry','failed','abandoned')),
 retry_count integer NOT NULL DEFAULT 0,
 max_attempts integer NOT NULL CHECK (max_attempts > 0),
 next_attempt_at timestamptz,
 owner_token uuid,
 lease_until timestamptz,
 heartbeat_at timestamptz,
 failure_reason text,
 result_ref jsonb,
 n8n_execution_id text,
 created_at timestamptz NOT NULL DEFAULT now(),
 started_at timestamptz,
 finished_at timestamptz,
 CHECK (retry_count >= 0 AND retry_count <= max_attempts),
 CHECK (status <> 'running' OR (owner_token IS NOT NULL AND lease_until IS NOT NULL)),
 CHECK (status NOT IN ('succeeded','failed','abandoned') OR finished_at IS NOT NULL)
);
CREATE INDEX operations_due ON pm_planning.operations(status,next_attempt_at);
CREATE INDEX operations_parent ON pm_planning.operations(parent_id);
CREATE TABLE pm_planning.model_lanes (
 lane_id text PRIMARY KEY,
 endpoint_key text NOT NULL UNIQUE,
 generation bigint NOT NULL DEFAULT 0 CHECK (generation >= 0),
 state text NOT NULL DEFAULT 'idle' CHECK (state IN ('idle','owned','quarantined')),
 owner_token uuid,
 current_call_id uuid UNIQUE,
 lease_until timestamptz,
 heartbeat_at timestamptz,
 residency_policy text NOT NULL DEFAULT 'ttl' CHECK (residency_policy IN ('ttl','pinned')),
 idle_ttl_s integer NOT NULL DEFAULT 600 CHECK (idle_ttl_s > 0),
 pinned_model text,
 quarantined_at timestamptz,
 recovery_evidence jsonb,
 updated_at timestamptz NOT NULL DEFAULT now(),
 CHECK (residency_policy <> 'pinned' OR pinned_model IS NOT NULL),
 CHECK (state <> 'owned' OR (owner_token IS NOT NULL AND current_call_id IS NOT NULL AND lease_until IS NOT NULL)),
 CHECK (state <> 'idle' OR (owner_token IS NULL AND current_call_id IS NULL))
);
CREATE TABLE pm_planning.llm_calls (
 id uuid PRIMARY KEY,
 operation_id uuid REFERENCES pm_planning.operations(id),
 call_key text NOT NULL UNIQUE,
 lane_id text REFERENCES pm_planning.model_lanes(lane_id),
 role text NOT NULL,
 requested_model text NOT NULL,
 local_binding jsonb,
 actual_model text,
 provider text NOT NULL CHECK (provider IN ('ollama','openrouter')),
 status text NOT NULL CHECK (status IN ('queued','running','succeeded','failed','uncertain')),
 queued_at timestamptz NOT NULL DEFAULT now(),
 started_at timestamptz,
 finished_at timestamptz,
 load_ns bigint CHECK (load_ns >= 0),
 prompt_eval_ns bigint CHECK (prompt_eval_ns >= 0),
 eval_ns bigint CHECK (eval_ns >= 0),
 total_ns bigint CHECK (total_ns >= 0),
 prompt_tokens bigint CHECK (prompt_tokens >= 0),
 completion_tokens bigint CHECK (completion_tokens >= 0),
 error_code text,
 attempt integer NOT NULL CHECK (attempt > 0),
 fallback_from_id uuid REFERENCES pm_planning.llm_calls(id),
 request_hash text NOT NULL CHECK (request_hash ~ '^[0-9a-f]{64}$'),
 result_ref text,
 UNIQUE (lane_id,id),
 CHECK (provider <> 'ollama' OR lane_id IS NOT NULL)
);
ALTER TABLE pm_planning.model_lanes ADD FOREIGN KEY (lane_id,current_call_id)
 REFERENCES pm_planning.llm_calls(lane_id,id);
CREATE UNIQUE INDEX llm_calls_single_running ON pm_planning.llm_calls(lane_id)
 WHERE provider='ollama' AND status='running';
CREATE INDEX llm_calls_fifo ON pm_planning.llm_calls(lane_id,status,queued_at,id);
CREATE INDEX llm_calls_operation ON pm_planning.llm_calls(operation_id);
INSERT INTO pm_planning.model_lanes(lane_id,endpoint_key) VALUES ('local','windows-ollama');
GRANT USAGE ON SCHEMA pm_planning TO autopm_p3_reviewer;
GRANT SELECT,INSERT,UPDATE ON pm_planning.operations,pm_planning.llm_calls TO autopm_p3_reviewer;
GRANT SELECT,UPDATE ON pm_planning.model_lanes TO autopm_p3_reviewer;
COMMENT ON SCHEMA pm_planning IS 'autopm-model-broker-v1';
\endif
COMMIT;
