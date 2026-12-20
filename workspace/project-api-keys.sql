-- Additive migration; also included in schema.sql for fresh installations.
CREATE TABLE IF NOT EXISTS pm_workspace.project_api_keys (
 id uuid PRIMARY KEY,
 project uuid REFERENCES pm_workspace.features(id) ON DELETE CASCADE,
 label text NOT NULL CHECK (length(label) BETWEEN 1 AND 100),
 base_url text NOT NULL,
 sealed text,
 encryption_key_version integer NOT NULL DEFAULT 1 CHECK (encryption_key_version > 0),
 last_four text NOT NULL CHECK (length(last_four) <= 4),
 configuration_revision bigint NOT NULL DEFAULT 1 CHECK (configuration_revision > 0),
 updated_at timestamptz NOT NULL DEFAULT now(),
 deleted_at timestamptz,
 CHECK ((deleted_at IS NULL) = (sealed IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS project_api_keys_project ON pm_workspace.project_api_keys(project);
REVOKE ALL ON pm_workspace.project_api_keys FROM PUBLIC;
GRANT SELECT,INSERT,UPDATE ON pm_workspace.project_api_keys TO autopm_p3_reviewer;
