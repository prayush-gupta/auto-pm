BEGIN;
-- A signed indexer must lock its source generation and record sync metadata.
-- Human source administration retains its existing project.configure policy.
CREATE POLICY source_service_sync ON rag.sources FOR UPDATE TO iam_application,iam_worker
 USING(current_setting('iam.operation',true)='documents.edit'
  AND collection_id::text=current_setting('iam.resource_id',true)
  AND iam.knowledge_access(collection_id,true))
 WITH CHECK(current_setting('iam.operation',true)='documents.edit'
  AND collection_id::text=current_setting('iam.resource_id',true)
  AND iam.knowledge_access(collection_id,true));
COMMIT;
