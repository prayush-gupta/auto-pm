BEGIN;
CREATE TABLE IF NOT EXISTS pm_planning.llm_checkpoints (
  call_id uuid PRIMARY KEY REFERENCES pm_planning.llm_calls(id) ON DELETE CASCADE,
  generation bigint NOT NULL,
  sequence integer NOT NULL CHECK (sequence > 0),
  content text NOT NULL,
  estimated_tokens integer NOT NULL CHECK (estimated_tokens >= 0),
  state text NOT NULL CHECK (state IN ('awaiting_activity','reasoning','output','completed','interrupted')),
  last_stream_activity_at timestamptz,
  last_novel_content_at timestamptz,
  saved_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  termination_reason text
);
GRANT SELECT, INSERT, UPDATE ON pm_planning.llm_checkpoints TO autopm_model_broker, autopm_p3_reviewer;
COMMIT;
