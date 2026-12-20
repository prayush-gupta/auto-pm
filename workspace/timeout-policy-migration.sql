BEGIN;
-- Expiration is an operator policy, not a fixed retention interval. PostgreSQL
-- infinity represents a disabled expiration while ownership/FKs remain intact.
ALTER TABLE pm_planning.llm_results DROP CONSTRAINT IF EXISTS llm_results_check;
ALTER TABLE pm_planning.llm_results ADD CONSTRAINT llm_results_check CHECK (expires_at>=created_at);
COMMIT;
