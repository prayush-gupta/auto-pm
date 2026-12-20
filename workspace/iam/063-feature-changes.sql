BEGIN;
CREATE TABLE iam.feature_changes (
 feature uuid NOT NULL REFERENCES pm_workspace.features(id),
 id uuid NOT NULL,
 source text,
 version integer NOT NULL,
 data jsonb NOT NULL,
 updated timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(feature,id), UNIQUE(feature,source)
);
ALTER TABLE iam.feature_changes ENABLE ROW LEVEL SECURITY;
ALTER TABLE iam.feature_changes FORCE ROW LEVEL SECURITY;
CREATE POLICY change_read ON iam.feature_changes FOR SELECT TO iam_application USING(iam.scoped_project_access(feature,false));
CREATE POLICY change_insert ON iam.feature_changes FOR INSERT TO iam_application
 WITH CHECK(iam.scoped_project_access(feature,true) AND current_setting('iam.operation',true) IN ('plans.edit','approval.decide'));
CREATE POLICY change_update ON iam.feature_changes FOR UPDATE TO iam_application
 USING(iam.scoped_project_access(feature,true) AND current_setting('iam.operation',true) IN ('plans.edit','approval.decide'))
 WITH CHECK(iam.scoped_project_access(feature,true));
CREATE POLICY change_conversion ON iam.feature_changes TO iam_provisioner USING(true) WITH CHECK(true);
GRANT SELECT,INSERT,UPDATE ON iam.feature_changes TO iam_application;
GRANT SELECT,UPDATE ON iam.feature_changes TO iam_provisioner;
COMMIT;
