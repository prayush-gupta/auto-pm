BEGIN;
CREATE POLICY job_manager_read ON rag.jobs FOR SELECT TO iam_application,iam_worker USING(current_setting('iam.operation',true)='project.configure' AND rag.source_access(source_id,true));
CREATE POLICY job_manager_retry ON rag.jobs FOR UPDATE TO iam_application,iam_worker USING(current_setting('iam.operation',true)='project.configure' AND rag.source_access(source_id,true)) WITH CHECK(current_setting('iam.operation',true)='project.configure' AND rag.source_access(source_id,true));
COMMIT;
