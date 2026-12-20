BEGIN;
SELECT pg_advisory_xact_lock(hashtext('autopm.closed-models.v1'));
ALTER TABLE pm_planning.llm_calls DROP CONSTRAINT IF EXISTS llm_calls_provider_check;
ALTER TABLE pm_planning.llm_calls ADD CONSTRAINT llm_calls_provider_check CHECK(provider IN ('ollama','openrouter','openai_compatible'));
ALTER TABLE pm_planning.llm_calls
 ADD COLUMN IF NOT EXISTS project_id uuid REFERENCES pm_workspace.features(id),
 ADD COLUMN IF NOT EXISTS key_id uuid REFERENCES pm_workspace.project_api_keys(id),
 ADD COLUMN IF NOT EXISTS key_label text,
 ADD COLUMN IF NOT EXISTS configuration_revision bigint,
 ADD COLUMN IF NOT EXISTS is_test boolean NOT NULL DEFAULT false,
 ADD COLUMN IF NOT EXISTS provider_error text,
 ADD COLUMN IF NOT EXISTS dispatch_expires_at timestamptz;
UPDATE pm_planning.llm_calls c SET project_id=o.project_id FROM pm_planning.operations o WHERE c.operation_id=o.id AND c.project_id IS NULL;
CREATE INDEX IF NOT EXISTS llm_calls_project_usage ON pm_planning.llm_calls(project_id,queued_at);
-- Preserve effective model strings/defaults; a null key always denotes native Ollama.
UPDATE pm_workspace.features p SET content=jsonb_set(content,'{settings,agentModels}',mapped.models)
 FROM (SELECT id,jsonb_object_agg(entry.key,CASE WHEN jsonb_typeof(entry.value)='string'
  THEN jsonb_build_object('model',entry.value,'key_id',NULL) ELSE entry.value END) models
  FROM pm_workspace.features CROSS JOIN LATERAL jsonb_each(COALESCE(content->'settings'->'agentModels','{}'::jsonb)) entry GROUP BY id) mapped
 WHERE p.id=mapped.id AND p.content->'settings'->'agentModels' IS DISTINCT FROM mapped.models;
DO $$ BEGIN IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='autopm_model_broker') THEN
 GRANT USAGE ON SCHEMA pm_workspace TO autopm_model_broker;
 GRANT SELECT(id,content) ON pm_workspace.features TO autopm_model_broker;
 GRANT SELECT ON pm_workspace.project_api_keys TO autopm_model_broker;
END IF; END $$;
COMMIT;
