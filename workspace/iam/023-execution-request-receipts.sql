BEGIN;
CREATE TABLE iam.execution_requests(
 actor_id uuid NOT NULL REFERENCES pm_workspace.users(identity_id),request_key text NOT NULL,
 request_hash text NOT NULL,execution_id uuid NOT NULL REFERENCES iam.execution_authorizations(id),
 created_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(actor_id,request_key));
ALTER TABLE iam.execution_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE iam.execution_requests FORCE ROW LEVEL SECURITY;
CREATE POLICY execution_request_control ON iam.execution_requests TO iam_provisioner USING(true) WITH CHECK(true);
REVOKE ALL ON iam.execution_requests FROM PUBLIC;
GRANT SELECT,INSERT ON iam.execution_requests TO iam_provisioner;
COMMIT;
