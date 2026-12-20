BEGIN;
CREATE TABLE pm_planning.epic_cleanup (
  project_id uuid NOT NULL REFERENCES pm_workspace.features(id),
  revision text NOT NULL,
  approved_by text NOT NULL,
  snapshot jsonb NOT NULL,
  proposal jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz,
  PRIMARY KEY (project_id,revision)
);
GRANT SELECT,INSERT,UPDATE ON pm_planning.epic_cleanup TO autopm_p3_reviewer;
COMMIT;
