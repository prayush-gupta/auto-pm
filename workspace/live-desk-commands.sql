BEGIN;
CREATE TABLE IF NOT EXISTS pm_live.action_context (
 project_id uuid NOT NULL REFERENCES pm_workspace.features(id), action_id text NOT NULL,
 handler text NOT NULL CHECK(handler IN ('lifecycle','external')),
 checkpoint jsonb NOT NULL, updated_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(project_id,action_id), FOREIGN KEY(project_id,action_id) REFERENCES pm_live.actions(project_id,id)
);
ALTER TABLE pm_live.commands ADD COLUMN IF NOT EXISTS lease_until timestamptz;
ALTER TABLE pm_live.commands ADD COLUMN IF NOT EXISTS attempt integer NOT NULL DEFAULT 0;
ALTER TABLE pm_live.commands ADD COLUMN IF NOT EXISTS outcome jsonb;
GRANT SELECT,INSERT,UPDATE ON pm_live.action_context TO autopm_p3_reviewer,autopm_p3_agent;
COMMIT;
