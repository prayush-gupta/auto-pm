BEGIN;
CREATE TABLE iam.executor_policy (
 scope text PRIMARY KEY,
 settings jsonb NOT NULL
);
ALTER TABLE iam.executor_policy ENABLE ROW LEVEL SECURITY;
ALTER TABLE iam.executor_policy FORCE ROW LEVEL SECURITY;
CREATE POLICY executor_control ON iam.executor_policy TO iam_provisioner USING(true) WITH CHECK(true);
GRANT SELECT,INSERT,UPDATE ON iam.executor_policy TO iam_provisioner;
COMMIT;
