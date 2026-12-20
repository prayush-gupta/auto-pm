BEGIN;
CREATE TABLE iam.audit_reviews (
 feature uuid NOT NULL REFERENCES pm_workspace.features(id),
 mode text NOT NULL CHECK(mode IN ('reconciliation','improvement')),
 version bigint NOT NULL DEFAULT 0,
 due timestamptz,
 state jsonb NOT NULL DEFAULT '{}',
 PRIMARY KEY(feature,mode)
);
CREATE INDEX audit_review_due ON iam.audit_reviews(due) WHERE due IS NOT NULL;
ALTER TABLE iam.audit_reviews ENABLE ROW LEVEL SECURITY;
ALTER TABLE iam.audit_reviews FORCE ROW LEVEL SECURITY;
CREATE POLICY review_read ON iam.audit_reviews FOR SELECT TO iam_application
 USING(iam.scoped_project_access(feature,false));
CREATE POLICY review_write ON iam.audit_reviews TO iam_application
 USING(iam.scoped_project_access(feature,true)) WITH CHECK(iam.scoped_project_access(feature,true));
GRANT SELECT,INSERT,UPDATE ON iam.audit_reviews TO iam_application;
DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='autopm_p3_reviewer') THEN
  GRANT USAGE ON SCHEMA iam TO autopm_p3_reviewer;
  GRANT SELECT,UPDATE ON iam.audit_reviews TO autopm_p3_reviewer;
  CREATE POLICY review_service ON iam.audit_reviews TO autopm_p3_reviewer USING(true) WITH CHECK(true);
 END IF;
END $$;
COMMIT;
