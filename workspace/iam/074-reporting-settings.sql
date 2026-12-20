ALTER TABLE pm_workspace.projects
 ADD COLUMN IF NOT EXISTS reporting_idle_days integer NOT NULL DEFAULT 14
 CHECK (reporting_idle_days BETWEEN 1 AND 365);
