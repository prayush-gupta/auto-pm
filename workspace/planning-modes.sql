BEGIN;
CREATE TABLE pm_planning.project_modes (
  project_id uuid PRIMARY KEY REFERENCES pm_workspace.features(id),
  mode text NOT NULL DEFAULT 'legacy_backlog' CHECK (mode IN ('legacy_backlog','incremental')),
  epoch bigint NOT NULL DEFAULT 1 CHECK (epoch > 0),
  next_epic_no bigint NOT NULL DEFAULT 1 CHECK (next_epic_no > 0),
  draining boolean NOT NULL DEFAULT false,
  changed_at timestamptz NOT NULL DEFAULT now(),
  changed_by text NOT NULL DEFAULT 'system',
  tracker_instance text,
  tracker_project_id bigint CHECK (tracker_project_id > 0),
  UNIQUE (tracker_instance,tracker_project_id)
);
ALTER TABLE pm_planning.operations ADD COLUMN mode_epoch bigint CHECK (mode_epoch > 0);
ALTER TABLE pm_planning.write_intents
  ALTER COLUMN epic_id DROP NOT NULL,
  ALTER COLUMN story_id DROP NOT NULL,
  ADD COLUMN mode_epoch bigint CHECK (mode_epoch > 0),
  ADD COLUMN publisher text NOT NULL DEFAULT 'incremental' CHECK (publisher IN ('incremental','legacy_backlog')),
  ADD COLUMN send_started_at timestamptz,
  DROP CONSTRAINT write_intents_target_check,
  ADD CHECK (
    (publisher='incremental' AND target='tracker_story' AND epic_id IS NOT NULL AND story_id IS NOT NULL)
    OR (publisher='legacy_backlog' AND target IN ('tracker_project','tracker_epic','tracker_story')
      AND epic_id IS NULL AND story_id IS NULL AND mode_epoch IS NOT NULL)
  );
CREATE INDEX write_intents_project_mode ON pm_planning.write_intents(project_id,mode_epoch,state);
GRANT SELECT,INSERT ON pm_planning.project_modes TO autopm_p3_reviewer;
COMMIT;
