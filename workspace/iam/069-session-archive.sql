BEGIN;
ALTER TABLE iam.sessions ADD COLUMN IF NOT EXISTS cleanup_archived_at timestamptz;
ALTER TABLE pm_workspace.sessions ADD COLUMN IF NOT EXISTS cleanup_archived_at timestamptz;
CREATE TABLE IF NOT EXISTS pm_workspace.session_cleanup_receipts(
 operation_id uuid PRIMARY KEY, recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 actor text NOT NULL, action text NOT NULL CHECK(action IN ('archive','restore','purge')),
 affected integer NOT NULL CHECK(affected BETWEEN 1 AND 500)
);
ALTER TABLE pm_workspace.session_cleanup_receipts ENABLE ROW LEVEL SECURITY;
ALTER TABLE pm_workspace.session_cleanup_receipts FORCE ROW LEVEL SECURITY;
DO $$
BEGIN
 IF to_regrole('autopm_p3_reviewer') IS NOT NULL THEN
  GRANT UPDATE(cleanup_archived_at) ON pm_workspace.sessions TO autopm_p3_reviewer;
  GRANT INSERT(operation_id,actor,action,affected) ON pm_workspace.session_cleanup_receipts TO autopm_p3_reviewer;
  IF NOT EXISTS (SELECT FROM pg_policy WHERE polrelid='pm_workspace.session_cleanup_receipts'::regclass AND polname='legacy_cleanup_insert') THEN
   CREATE POLICY legacy_cleanup_insert ON pm_workspace.session_cleanup_receipts
    FOR INSERT TO autopm_p3_reviewer WITH CHECK(true);
  END IF;
 END IF;
END $$;
COMMIT;
