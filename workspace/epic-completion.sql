BEGIN;
CREATE TABLE pm_planning.epic_planning_revisions (
  project_id uuid NOT NULL REFERENCES pm_workspace.features(id),
  revision text NOT NULL,
  record jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(project_id,revision)
);
CREATE TABLE pm_planning.epic_merge_aliases (
  project_id uuid NOT NULL,
  retired_epic_id uuid NOT NULL,
  survivor_epic_id uuid NOT NULL,
  cleanup_revision text NOT NULL,
  transferred jsonb NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(project_id,retired_epic_id),
  FOREIGN KEY(project_id,retired_epic_id) REFERENCES pm_planning.epics(project_id,id),
  FOREIGN KEY(project_id,survivor_epic_id) REFERENCES pm_planning.epics(project_id,id),
  FOREIGN KEY(project_id,cleanup_revision) REFERENCES pm_planning.epic_cleanup(project_id,revision),
  CHECK(retired_epic_id<>survivor_epic_id)
);
GRANT SELECT,INSERT ON pm_planning.epic_planning_revisions,pm_planning.epic_merge_aliases TO autopm_p3_reviewer;
COMMIT;
