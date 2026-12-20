BEGIN;
ALTER TABLE rag.records ADD COLUMN IF NOT EXISTS published boolean NOT NULL DEFAULT true;
CREATE TABLE IF NOT EXISTS rag.job_records(job_id uuid NOT NULL REFERENCES rag.jobs(id),source_id uuid NOT NULL,id text NOT NULL,version text NOT NULL,PRIMARY KEY(job_id,source_id,id),FOREIGN KEY(source_id,id,version) REFERENCES rag.records(source_id,id,version));
ALTER TABLE rag.job_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE rag.job_records FORCE ROW LEVEL SECURITY;
CREATE POLICY job_record_owner ON rag.job_records TO iam_application,iam_worker USING(EXISTS(SELECT 1 FROM rag.jobs j WHERE j.id=job_records.job_id)) WITH CHECK(EXISTS(SELECT 1 FROM rag.jobs j WHERE j.id=job_records.job_id));
GRANT SELECT,INSERT,UPDATE ON rag.job_records TO iam_application,iam_worker;
ALTER POLICY record_read ON rag.records USING((published OR current_setting('iam.operation',true)='project.configure') AND rag.source_access(source_id,false) AND (cardinality(allowed_users)=0 OR nullif(current_setting('iam.actor_id',true),'')::uuid=ANY(allowed_users)));
COMMIT;
