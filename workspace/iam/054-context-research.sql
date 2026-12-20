BEGIN;
CREATE TABLE iam.context_research (
 id uuid PRIMARY KEY, actor uuid NOT NULL,
 project_id uuid NOT NULL REFERENCES pm_workspace.projects(id),
 feature_id uuid REFERENCES pm_workspace.features(id),
 version integer NOT NULL DEFAULT 1,
 job jsonb NOT NULL, updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX research_owner_history ON iam.context_research(actor,project_id,feature_id,updated_at DESC);
ALTER TABLE iam.context_research ENABLE ROW LEVEL SECURITY;
ALTER TABLE iam.context_research FORCE ROW LEVEL SECURITY;
CREATE POLICY control_research ON iam.context_research TO iam_provisioner USING(true) WITH CHECK(true);
REVOKE ALL ON iam.context_research FROM PUBLIC;
GRANT SELECT,INSERT,UPDATE ON iam.context_research TO iam_provisioner;
COMMIT;
