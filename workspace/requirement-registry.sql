BEGIN;
CREATE TABLE pm_planning.requirement_registry (
  project_id uuid NOT NULL REFERENCES pm_workspace.features(id),
  requirement_key text NOT NULL,
  normalized_text text NOT NULL,
  evidence jsonb NOT NULL CHECK (jsonb_typeof(evidence)='array'),
  present boolean NOT NULL DEFAULT true,
  PRIMARY KEY (project_id,requirement_key)
);
GRANT SELECT,INSERT,UPDATE ON pm_planning.requirement_registry TO autopm_p3_reviewer;
COMMIT;
