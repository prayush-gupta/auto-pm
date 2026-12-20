-- Existing raw checkpoints are intentionally not migrated into validated results.
-- New envelopes share the existing table under run_key=validated-stages-v1.
BEGIN;
GRANT UPDATE ON pm_planning.epic_planning_checkpoints TO autopm_p3_reviewer;
ALTER TABLE pm_planning.requirement_checkpoints ADD COLUMN IF NOT EXISTS last_used_at timestamptz NOT NULL DEFAULT now();
ALTER TABLE pm_planning.requirement_checkpoints ADD COLUMN IF NOT EXISTS active boolean NOT NULL DEFAULT true;
ALTER TABLE pm_planning.requirement_checkpoints DROP CONSTRAINT requirement_checkpoints_pkey;
ALTER TABLE pm_planning.requirement_checkpoints ADD PRIMARY KEY(project_id,source_id,section_id,content_hash);
COMMIT;
