BEGIN;
ALTER TABLE pm_planning.epics ADD COLUMN tracker_title text, ADD COLUMN initiative_key text,
  ADD COLUMN source_page_id text, ADD COLUMN source_page_url text,
  ADD COLUMN dev_plan_collection_id text, ADD COLUMN dev_plan_revision text;
ALTER TABLE pm_planning.epics DROP CONSTRAINT epics_state_check,
  ADD CHECK (state IN ('draft','creating','awaiting_approval','active','rejected'));
DO $$
DECLARE old_constraint name;
BEGIN
  SELECT conname INTO STRICT old_constraint FROM pg_constraint
  WHERE conrelid='pm_planning.write_intents'::regclass AND contype='c'
    AND pg_get_constraintdef(oid) LIKE '%epic_id IS NOT NULL%publisher%legacy_backlog%';
  EXECUTE format('ALTER TABLE pm_planning.write_intents DROP CONSTRAINT %I',old_constraint);
END $$;
ALTER TABLE pm_planning.write_intents ADD CONSTRAINT write_intents_lifecycle_scope CHECK (
    (publisher='incremental' AND ((target='tracker_story' AND epic_id IS NOT NULL AND story_id IS NOT NULL)
      OR (target='tracker_epic' AND epic_id IS NOT NULL AND story_id IS NULL)))
    OR (publisher='legacy_backlog' AND target IN ('tracker_project','tracker_epic','tracker_story')
      AND epic_id IS NULL AND story_id IS NULL AND mode_epoch IS NOT NULL)
  );
CREATE TABLE pm_planning.doc_epic_map (
  project_id uuid NOT NULL REFERENCES pm_workspace.features(id),
  source_page_id text NOT NULL,
  initiative_key text NOT NULL,
  source_hash text NOT NULL,
  proposal jsonb NOT NULL,
  status text NOT NULL CHECK (status IN ('documentation_only','waiting_for_dev_plan','in_review','linked','rejected')),
  epic_id uuid,
  decision_by text,
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (project_id,epic_id) REFERENCES pm_planning.epics(project_id,id),
  PRIMARY KEY(project_id,source_page_id,initiative_key)
);
CREATE TABLE pm_planning.publications (
  id uuid PRIMARY KEY,
  project_id uuid NOT NULL,
  epic_id uuid NOT NULL UNIQUE,
  collection_id text NOT NULL,
  outline_doc_id text UNIQUE,
  create_started_at timestamptz,
  desired_markdown text NOT NULL,
  desired_hash text NOT NULL,
  published_hash text,
  last_written_at timestamptz,
  owner_token uuid,
  lease_until timestamptz,
  in_flight_hash text,
  FOREIGN KEY (project_id,epic_id) REFERENCES pm_planning.epics(project_id,id)
);
GRANT SELECT,INSERT,UPDATE ON pm_planning.doc_epic_map,pm_planning.publications TO autopm_p3_reviewer;
COMMIT;
