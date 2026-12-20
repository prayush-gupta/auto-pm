BEGIN;
CREATE TABLE iam.service_runs(
 grant_id uuid NOT NULL REFERENCES iam.service_grants(id),run_key text NOT NULL,
 request_hash text NOT NULL,execution_id uuid NOT NULL REFERENCES iam.execution_authorizations(id),
 created_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(grant_id,run_key));
ALTER TABLE iam.service_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE iam.service_runs FORCE ROW LEVEL SECURITY;
CREATE POLICY service_run_control ON iam.service_runs TO iam_provisioner USING(true) WITH CHECK(true);
REVOKE ALL ON iam.service_runs FROM PUBLIC;
GRANT SELECT,INSERT ON iam.service_runs TO iam_provisioner;
COMMIT;
