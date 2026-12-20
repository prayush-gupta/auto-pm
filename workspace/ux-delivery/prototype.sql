CREATE TABLE IF NOT EXISTS pm_workspace.prototype_sessions(
 scope text PRIMARY KEY,
 generation integer NOT NULL DEFAULT 1,
 output jsonb NOT NULL
);
GRANT SELECT,INSERT,UPDATE ON pm_workspace.prototype_sessions TO autopm_p3_reviewer,autopm_p3_agent;
DO $preview$
BEGIN
 IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='autopm_application') THEN
  GRANT SELECT,INSERT,UPDATE ON pm_workspace.prototype_sessions TO autopm_application;
 END IF;
END
$preview$;
