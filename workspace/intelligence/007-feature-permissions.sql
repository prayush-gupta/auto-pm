BEGIN;
CREATE TABLE rag.feature_grants(user_id uuid NOT NULL REFERENCES pm_workspace.users(identity_id),feature text NOT NULL CHECK(feature IN ('enterprise_search','index_admin')),enabled boolean NOT NULL DEFAULT true,PRIMARY KEY(user_id,feature));
ALTER TABLE rag.feature_grants ENABLE ROW LEVEL SECURITY;
ALTER TABLE rag.feature_grants FORCE ROW LEVEL SECURITY;
CREATE POLICY feature_control ON rag.feature_grants TO iam_provisioner USING(true) WITH CHECK(true);
GRANT SELECT,INSERT,UPDATE ON rag.feature_grants TO iam_provisioner;
COMMIT;
