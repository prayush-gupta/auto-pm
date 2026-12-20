-- Bootstrap runs before the hierarchy migrations. Keep legacy uniqueness
-- until migration 066 installs verified, Feature-scoped package discovery.
BEGIN;
DO $$
BEGIN
 IF to_regclass('pm_live.grooming_features') IS NULL THEN
  CREATE OR REPLACE VIEW pm_live.grooming_destinations AS
  SELECT m.tracker_project_id::integer AS project_id
  FROM pm_workspace.features p
  JOIN pm_planning.project_modes m ON m.project_id=p.id
  WHERE NOT m.draining AND m.tracker_project_id IS NOT NULL
    AND p.state <> 'archived'
    AND coalesce(p.content->'openProject'->>'id',p.content->'settings'->>'openProjectId')=m.tracker_project_id::text
    AND (SELECT count(*) FROM pm_planning.project_modes other
         WHERE other.tracker_project_id=m.tracker_project_id)=1;
 END IF;
END $$;
REVOKE ALL ON pm_live.grooming_destinations FROM PUBLIC;
GRANT SELECT ON pm_live.grooming_destinations TO autopm_p3_agent,autopm_p3_reviewer;
COMMIT;
