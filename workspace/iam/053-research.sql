BEGIN;
CREATE TABLE iam.research_policy (
 scope text PRIMARY KEY, settings jsonb NOT NULL
);
CREATE TABLE iam.research_reservations (
 feature_id uuid REFERENCES pm_workspace.features(id),
 project_id uuid NOT NULL REFERENCES pm_workspace.projects(id),
 investigation uuid NOT NULL, round integer NOT NULL,
 provider text NOT NULL, reserved_mills integer NOT NULL CHECK(reserved_mills>=0),
 created_at timestamptz NOT NULL DEFAULT now(), outcome jsonb,
 actor uuid, connection_id uuid, contextual boolean, started_at timestamptz,
 poll_after timestamptz, lease uuid, cancellation boolean NOT NULL DEFAULT false,
 settled_at timestamptz, result jsonb,
 PRIMARY KEY(project_id,investigation,round)
);
CREATE INDEX research_pending ON iam.research_reservations(poll_after) WHERE poll_after IS NOT NULL;
CREATE INDEX research_window ON iam.research_reservations(created_at,project_id);
DO $$
DECLARE t text;
BEGIN
 FOREACH t IN ARRAY ARRAY['research_policy','research_reservations'] LOOP
  EXECUTE format('ALTER TABLE iam.%I ENABLE ROW LEVEL SECURITY',t);
  EXECUTE format('ALTER TABLE iam.%I FORCE ROW LEVEL SECURITY',t);
  EXECUTE format('CREATE POLICY research_control ON iam.%I TO iam_provisioner USING(true) WITH CHECK(true)',t);
  EXECUTE format('GRANT SELECT,INSERT,UPDATE ON iam.%I TO iam_provisioner',t);
 END LOOP;
END $$;
COMMIT;
