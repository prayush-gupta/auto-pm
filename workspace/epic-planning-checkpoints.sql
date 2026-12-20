BEGIN;
CREATE TABLE pm_planning.epic_planning_checkpoints (
  project_id uuid NOT NULL REFERENCES pm_workspace.features(id),
  run_key text NOT NULL,
  batch_key text NOT NULL,
  response jsonb NOT NULL,
  PRIMARY KEY(project_id,run_key,batch_key)
);
GRANT SELECT,INSERT,DELETE ON pm_planning.epic_planning_checkpoints TO autopm_p3_reviewer;
COMMIT;
