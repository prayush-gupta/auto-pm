BEGIN;
ALTER TABLE pm_live.events ADD COLUMN IF NOT EXISTS severity text NOT NULL DEFAULT 'info';
ALTER TABLE pm_live.events ADD COLUMN IF NOT EXISTS work_package_id text;
ALTER TABLE pm_live.events ADD COLUMN IF NOT EXISTS session_id text;
ALTER TABLE pm_live.events ADD COLUMN IF NOT EXISTS correlation_id text;
ALTER TABLE pm_live.events ADD COLUMN IF NOT EXISTS parent_event_id text;
ALTER TABLE pm_live.events ADD COLUMN IF NOT EXISTS producer_sequence bigint;
ALTER TABLE pm_live.events ADD COLUMN IF NOT EXISTS message_id text;
ALTER TABLE pm_live.events ADD COLUMN IF NOT EXISTS content_type text;
ALTER TABLE pm_live.events ADD COLUMN IF NOT EXISTS language text;
ALTER TABLE pm_live.events ADD COLUMN IF NOT EXISTS completion_status text;
ALTER TABLE pm_live.events ADD COLUMN IF NOT EXISTS tool_call_id text;
ALTER TABLE pm_live.events ADD COLUMN IF NOT EXISTS artifact_id text;
ALTER TABLE pm_live.events ADD COLUMN IF NOT EXISTS artifact_version integer;
ALTER TABLE pm_live.activities ADD COLUMN IF NOT EXISTS metrics jsonb NOT NULL DEFAULT '{}'::jsonb;
CREATE INDEX IF NOT EXISTS live_events_execution_cursor ON pm_live.events(project_id,execution_id,id);
CREATE INDEX IF NOT EXISTS live_events_run_cursor ON pm_live.events(project_id,run_id,id);
CREATE TABLE IF NOT EXISTS pm_live.artifact_approvals(
 project_id uuid NOT NULL,id text NOT NULL,version integer NOT NULL,command_id text NOT NULL,
 decision text NOT NULL,actor text NOT NULL,at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(project_id,command_id), FOREIGN KEY(project_id,id,version) REFERENCES pm_live.artifacts(project_id,id,version)
);
GRANT SELECT,INSERT ON pm_live.artifact_approvals TO autopm_p3_reviewer,autopm_p3_agent;
COMMIT;
