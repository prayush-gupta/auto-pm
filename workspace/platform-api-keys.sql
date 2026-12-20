-- Existing project keys retain their owners. A platform credential has no project.
BEGIN;
ALTER TABLE pm_workspace.project_api_keys ALTER COLUMN project DROP NOT NULL;
CREATE TABLE IF NOT EXISTS pm_workspace.platform_api_key_events (
 id bigserial PRIMARY KEY,
 actor text NOT NULL,
 action text NOT NULL CHECK(action IN ('saved','deleted')),
 key_id uuid NOT NULL REFERENCES pm_workspace.project_api_keys(id),
 created_at timestamptz NOT NULL DEFAULT now()
);
REVOKE ALL ON pm_workspace.platform_api_key_events FROM PUBLIC;
GRANT SELECT,INSERT ON pm_workspace.platform_api_key_events TO autopm_p3_reviewer;
GRANT USAGE ON SEQUENCE pm_workspace.platform_api_key_events_id_seq TO autopm_p3_reviewer;
COMMIT;
