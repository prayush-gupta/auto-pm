BEGIN;
CREATE TABLE IF NOT EXISTS pm_live.tracker_history_queue (
 project_id uuid NOT NULL REFERENCES pm_workspace.features(id),work_package_id text NOT NULL,
 requested_revision integer NOT NULL,state text NOT NULL DEFAULT 'pending',attempts integer NOT NULL DEFAULT 0,
 available_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(project_id,work_package_id)
);
GRANT SELECT,INSERT,UPDATE ON pm_live.tracker_history_queue TO autopm_p3_reviewer,autopm_p3_agent;
COMMIT;
