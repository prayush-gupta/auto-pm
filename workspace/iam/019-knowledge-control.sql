BEGIN;
ALTER TABLE iam.tool_outbox ENABLE ROW LEVEL SECURITY;
ALTER TABLE iam.tool_outbox FORCE ROW LEVEL SECURITY;
CREATE POLICY tool_outbox_control ON iam.tool_outbox TO iam_provisioner USING(true) WITH CHECK(true);
GRANT SELECT,INSERT,UPDATE ON iam.tool_outbox TO iam_provisioner;
GRANT SELECT,INSERT,UPDATE ON iam.knowledge_collections,iam.knowledge_shares TO iam_provisioner;
CREATE POLICY knowledge_control ON iam.knowledge_collections TO iam_provisioner USING(true) WITH CHECK(true);
CREATE POLICY knowledge_share_control ON iam.knowledge_shares TO iam_provisioner USING(true) WITH CHECK(true);
-- Backend control may explicitly assume the narrower content role for one
-- transaction. Membership does not inherit content privileges implicitly.
GRANT iam_worker TO iam_provisioner WITH INHERIT FALSE;
COMMIT;
