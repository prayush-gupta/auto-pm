BEGIN;
CREATE TABLE iam.independent_grants (
 session_key text PRIMARY KEY CHECK(session_key ~ '^[a-f0-9]{64}$'),
 project uuid NOT NULL REFERENCES pm_workspace.projects(id),
 feature uuid NOT NULL REFERENCES pm_workspace.features(id),
 execution text NOT NULL,
 assignment jsonb NOT NULL,
 expires_at timestamptz NOT NULL,
 revoked_at timestamptz
);
ALTER TABLE iam.independent_grants ENABLE ROW LEVEL SECURITY;
ALTER TABLE iam.independent_grants FORCE ROW LEVEL SECURITY;
CREATE POLICY independent_control ON iam.independent_grants TO iam_provisioner USING(true) WITH CHECK(true);
GRANT SELECT,INSERT,UPDATE(revoked_at) ON iam.independent_grants TO iam_provisioner;
GRANT SELECT(project,state) ON pm_workspace.execution_controls TO iam_provisioner;
CREATE POLICY independent_controls_read ON pm_workspace.execution_controls FOR SELECT TO iam_provisioner USING(true);
CREATE UNIQUE INDEX independent_attempt ON iam.independent_grants
 (feature,execution,(assignment->'revision'->>'generation'),(assignment->'request'->>'role'))
 WHERE assignment->'request'->>'role' IN ('review','author','quality','functional','defect') AND revoked_at IS NULL;
COMMIT;
