-- Optional result retention is independent of finite security and ownership.
ALTER TABLE pm_planning.llm_results DROP CONSTRAINT IF EXISTS llm_results_check;
ALTER TABLE pm_planning.llm_results ADD CONSTRAINT llm_results_check CHECK (expires_at>=created_at);
