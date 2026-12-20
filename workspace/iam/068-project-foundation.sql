BEGIN;
CREATE TABLE pm_workspace.project_foundations (
 project_id uuid PRIMARY KEY REFERENCES pm_workspace.projects(id),
 version bigint NOT NULL DEFAULT 0,
 state jsonb NOT NULL DEFAULT '{"head":0,"components":[],"plans":[],"work":[],"drafts":[]}',
 CHECK (jsonb_typeof(state)='object' AND version>=0)
);
CREATE TABLE pm_workspace.foundation_events (
 project_id uuid REFERENCES pm_workspace.project_foundations(project_id),
 version bigint NOT NULL,
 actor text NOT NULL CHECK(length(actor)>0),
 recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 event jsonb NOT NULL,
 PRIMARY KEY(project_id,version)
);
CREATE UNIQUE INDEX foundation_approved_once ON pm_workspace.foundation_events
 (project_id, ((event->'revision'->>'number')::bigint)) WHERE event ? 'revision';
REVOKE ALL ON pm_workspace.project_foundations,pm_workspace.foundation_events FROM PUBLIC;
GRANT SELECT,INSERT,UPDATE ON pm_workspace.project_foundations TO iam_provisioner;
GRANT SELECT,INSERT ON pm_workspace.foundation_events TO iam_provisioner;
CREATE FUNCTION pm_workspace.init_foundation() RETURNS trigger
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 INSERT INTO pm_workspace.project_foundations(project_id) VALUES(NEW.id);
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION pm_workspace.init_foundation() FROM PUBLIC;
CREATE TRIGGER project_foundation_created AFTER INSERT ON pm_workspace.projects
 FOR EACH ROW EXECUTE FUNCTION pm_workspace.init_foundation();
INSERT INTO pm_workspace.project_foundations(project_id,state)
 SELECT id,'{"head":0,"components":[],"plans":[],"work":[],"drafts":[],"migrationPending":true}'::jsonb
 FROM pm_workspace.projects;
COMMIT;
