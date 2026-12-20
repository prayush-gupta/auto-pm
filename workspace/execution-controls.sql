BEGIN;
CREATE TABLE IF NOT EXISTS pm_workspace.execution_controls (
 project uuid PRIMARY KEY REFERENCES pm_workspace.features(id),
 state text NOT NULL CHECK(state IN ('running','paused','aborted')),
 actor text NOT NULL,updated_at timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT,INSERT,UPDATE ON pm_workspace.execution_controls TO autopm_p3_reviewer,autopm_p3_agent;
COMMIT;
