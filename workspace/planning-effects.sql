BEGIN;
ALTER TABLE pm_planning.write_intents
  ADD COLUMN expected_tracker_version bigint CHECK (expected_tracker_version >= 0),
  DROP CONSTRAINT write_intents_action_check,
  DROP CONSTRAINT write_intents_lifecycle_scope,
  ADD CONSTRAINT write_intents_lifecycle_scope CHECK (
    (publisher='incremental' AND epic_id IS NOT NULL AND (
      (target='tracker_story' AND action='create' AND story_id IS NOT NULL)
      OR (target='tracker_epic' AND action='create' AND story_id IS NULL)
      OR (target='tracker_patch' AND action='update' AND story_id IS NOT NULL AND expected_tracker_version IS NOT NULL)
      OR (target='tracker_relation' AND action='link' AND story_id IS NOT NULL)))
    OR (publisher='legacy_backlog' AND target IN ('tracker_project','tracker_epic','tracker_story')
      AND action='create' AND epic_id IS NULL AND story_id IS NULL AND mode_epoch IS NOT NULL)
  );
ALTER TABLE pm_planning.write_intents DROP CONSTRAINT write_intents_story_id_target_action_key;
CREATE UNIQUE INDEX write_intents_one_story_create ON pm_planning.write_intents(story_id)
  WHERE target='tracker_story' AND publisher='incremental';
CREATE UNIQUE INDEX write_intents_one_unsettled_patch ON pm_planning.write_intents(story_id)
  WHERE target='tracker_patch' AND state IN ('reserved','sending','uncertain','retryable');
CREATE TABLE pm_planning.change_requests (
  id uuid PRIMARY KEY REFERENCES pm_planning.operations(id),
  project_id uuid NOT NULL,
  epic_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('rename','cancel','split','merge')),
  effects jsonb NOT NULL,
  rationale text NOT NULL,
  status text NOT NULL CHECK (status IN ('proposed','approved','rejected','applied')),
  requested_by text NOT NULL,
  decided_by text,
  decided_at timestamptz,
  FOREIGN KEY (project_id,epic_id) REFERENCES pm_planning.epics(project_id,id)
);
CREATE TABLE pm_planning.story_relations (
  id uuid PRIMARY KEY,
  project_id uuid NOT NULL,
  epic_id uuid NOT NULL,
  story_id uuid NOT NULL,
  depends_on_story_id uuid NOT NULL,
  originating_plan_id uuid NOT NULL REFERENCES pm_planning.story_plans(id),
  state text NOT NULL CHECK (state IN ('pending','creating','applied')),
  tracker_relation_id bigint,
  intent_id uuid UNIQUE REFERENCES pm_planning.write_intents(id),
  UNIQUE (story_id,depends_on_story_id),
  FOREIGN KEY (project_id,epic_id,story_id) REFERENCES pm_planning.stories(project_id,epic_id,id),
  FOREIGN KEY (project_id,epic_id,depends_on_story_id) REFERENCES pm_planning.stories(project_id,epic_id,id),
  CHECK (story_id <> depends_on_story_id)
);
GRANT SELECT,INSERT,UPDATE ON pm_planning.change_requests,pm_planning.story_relations TO autopm_p3_reviewer;
COMMIT;
