BEGIN;
-- Signed writers need to see their collection's unpublished versions for
-- conflict handling, embedding reuse and atomic publication. Retrieval uses
-- content.view and therefore cannot see staging through this policy.
CREATE POLICY record_service_staging ON rag.records FOR SELECT TO iam_application,iam_worker
 USING(current_setting('iam.operation',true)='documents.edit'
  AND rag.source_access(source_id,true)
  AND EXISTS(SELECT 1 FROM rag.sources s WHERE s.id=records.source_id
   AND s.collection_id::text=current_setting('iam.resource_id',true))
  AND (cardinality(allowed_users)=0 OR nullif(current_setting('iam.actor_id',true),'')::uuid=ANY(allowed_users)));
COMMIT;
