BEGIN;
CREATE TABLE pm_planning.epic_registry (
  project_id uuid NOT NULL REFERENCES pm_workspace.features(id),
  tracker_project_id bigint NOT NULL CHECK (tracker_project_id > 0),
  tracker_wp_id bigint NOT NULL CHECK (tracker_wp_id > 0),
  planning_epic_id uuid,
  title text NOT NULL,
  lock_version bigint NOT NULL CHECK (lock_version >= 0),
  present boolean NOT NULL DEFAULT true,
  PRIMARY KEY (project_id, tracker_project_id, tracker_wp_id),
  FOREIGN KEY (project_id, planning_epic_id) REFERENCES pm_planning.epics(project_id,id)
);
GRANT SELECT,INSERT,UPDATE ON pm_planning.epic_registry TO autopm_p3_reviewer;
COMMIT;
