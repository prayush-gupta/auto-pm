BEGIN;
CREATE POLICY job_scoped_summary ON rag.jobs FOR SELECT TO iam_application,iam_worker USING(
 current_setting('iam.operation',true)='execution.summary' AND rag.source_access(source_id,false)
 AND EXISTS(SELECT 1 FROM rag.sources s WHERE s.id=jobs.source_id AND s.collection_id::text=current_setting('iam.resource_id',true)));
COMMIT;
