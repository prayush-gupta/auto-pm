BEGIN;
ALTER POLICY source_read ON rag.sources USING(
 rag.collection_active(collection_id) AND iam.knowledge_access(collection_id,false)
 AND (cardinality(allowed_users)=0 OR nullif(current_setting('iam.actor_id',true),'')::uuid=ANY(allowed_users))
 AND (nullif(current_setting('iam.execution_id',true),'') IS NULL
  OR current_setting('iam.resource_kind',true)='knowledge_collection'
   AND collection_id::text=current_setting('iam.resource_id',true)));
-- Resolve RLS-visible active sources once per statement rather than repeatedly
-- calling a correlated source-access function for every record/chunk/page.
-- rag.sources retains its FORCE RLS policy for current project/collection and
-- source ACLs. Per-record ACL and publication fences remain here.
ALTER POLICY record_read ON rag.records USING(
 CASE current_setting('iam.operation',true)
  WHEN 'project.configure' THEN rag.source_access(source_id,false)
  -- The resource-exact record_service_staging policy covers signed writers.
  WHEN 'documents.edit' THEN false
  ELSE published AND source_id IN (SELECT s.id FROM rag.sources s WHERE s.state='active')
 END
 AND (cardinality(allowed_users)=0 OR nullif(current_setting('iam.actor_id',true),'')::uuid=ANY(allowed_users)));
COMMIT;
