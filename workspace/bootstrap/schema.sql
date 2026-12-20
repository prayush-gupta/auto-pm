-- Apply after Workspace schema and pm_planning installation, as schema owner.
BEGIN;
CREATE TABLE IF NOT EXISTS pm_planning.bootstrap_runs (
 id uuid PRIMARY KEY,
 project_id uuid NOT NULL REFERENCES pm_workspace.features(id),
 request_key uuid NOT NULL,
 input_hash text NOT NULL,
 intake jsonb NOT NULL,
 lifecycle text NOT NULL DEFAULT 'bootstrapping' CHECK(lifecycle IN ('bootstrapping','foundation','active')),
 created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(project_id,request_key)
);
CREATE UNIQUE INDEX IF NOT EXISTS bootstrap_one_unfinished_run
 ON pm_planning.bootstrap_runs(project_id) WHERE lifecycle<>'active';
CREATE TABLE IF NOT EXISTS pm_planning.bootstrap_attempts (
 id uuid PRIMARY KEY,
 run_id uuid NOT NULL REFERENCES pm_planning.bootstrap_runs(id),
 stage text NOT NULL CHECK(stage IN ('discovery','requirements','architecture','development_plan','epic_planning','foundation_exit')),
 attempt integer NOT NULL CHECK(attempt>0),
 status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','running','blocked','awaiting_approval','approved','failed','skipped')),
 operation_id uuid UNIQUE REFERENCES pm_workspace.lifecycle_operations(id),
 input_hash text NOT NULL,
 approval_reference jsonb,
 feedback jsonb,
 error jsonb,
 progress jsonb NOT NULL DEFAULT '{}',
 created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(run_id,stage,attempt)
);
CREATE UNIQUE INDEX IF NOT EXISTS bootstrap_one_live_attempt
 ON pm_planning.bootstrap_attempts(run_id,stage) WHERE status IN ('pending','running','blocked','awaiting_approval');
CREATE TABLE IF NOT EXISTS pm_planning.bootstrap_artifacts (
 id uuid PRIMARY KEY,
 attempt_id uuid NOT NULL REFERENCES pm_planning.bootstrap_attempts(id),
 logical_id text NOT NULL,
 version integer NOT NULL CHECK(version>0),
 content_hash text NOT NULL,
 content jsonb NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(attempt_id,logical_id,version)
);
CREATE TABLE IF NOT EXISTS pm_planning.bootstrap_dependencies (
 artifact_id uuid NOT NULL REFERENCES pm_planning.bootstrap_artifacts(id),
 depends_on uuid NOT NULL REFERENCES pm_planning.bootstrap_artifacts(id),
 PRIMARY KEY(artifact_id,depends_on),
 CHECK(artifact_id<>depends_on)
);
ALTER TABLE pm_planning.bootstrap_attempts ADD COLUMN IF NOT EXISTS progress jsonb NOT NULL DEFAULT '{}';
ALTER TABLE pm_planning.blocker_questions ADD COLUMN IF NOT EXISTS decision_options jsonb NOT NULL DEFAULT '{}';
GRANT SELECT,INSERT ON pm_planning.bootstrap_artifacts,pm_planning.bootstrap_dependencies TO autopm_p3_reviewer;
GRANT SELECT,INSERT,UPDATE ON pm_planning.bootstrap_runs TO autopm_p3_reviewer;
GRANT SELECT,INSERT,UPDATE ON pm_planning.bootstrap_attempts TO autopm_p3_reviewer;
COMMIT;
