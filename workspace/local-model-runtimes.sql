-- Additive upgrade for existing brokers. Historical null bindings mean Ollama.
ALTER TABLE pm_planning.llm_calls ADD COLUMN IF NOT EXISTS local_binding jsonb;
