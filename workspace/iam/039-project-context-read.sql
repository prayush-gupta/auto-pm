BEGIN;
-- Include the existing Project description in the same scoped guidance reads.
GRANT SELECT(description) ON pm_workspace.projects TO iam_application,iam_worker;
DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='autopm_p3_reviewer') THEN
  GRANT SELECT(description) ON pm_workspace.projects TO autopm_p3_reviewer;
 END IF;
END $$;
COMMIT;
