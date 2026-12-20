BEGIN;
ALTER TABLE pm_live.activities ADD COLUMN IF NOT EXISTS work_package_id text;
COMMIT;
