BEGIN;
ALTER TABLE pm_live.action_context DROP CONSTRAINT IF EXISTS action_context_handler_check;
ALTER TABLE pm_live.action_context ADD CONSTRAINT action_context_handler_check CHECK(handler IN ('lifecycle','external','native'));
COMMIT;
