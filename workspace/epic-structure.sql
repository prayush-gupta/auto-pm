BEGIN;
CREATE TABLE pm_planning.epic_structure (
  project_id uuid PRIMARY KEY REFERENCES pm_workspace.features(id),
  revision text NOT NULL,
  source_revision text NOT NULL,
  structure jsonb NOT NULL,
  approved_by text,
  approved_at timestamptz,
  CHECK ((approved_by IS NULL) = (approved_at IS NULL))
);
GRANT SELECT,INSERT,UPDATE ON pm_planning.epic_structure TO autopm_p3_reviewer;
COMMIT;
