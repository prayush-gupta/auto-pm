-- For installations which applied the initial development schema before fences.
BEGIN;
CREATE OR REPLACE FUNCTION rag.source_access(source uuid,writing boolean) RETURNS boolean LANGUAGE sql STABLE AS $$
 SELECT EXISTS(SELECT 1 FROM rag.sources s WHERE s.id=source AND s.state='active'
 AND (NOT writing OR current_setting('iam.operation',true) IN ('project.configure','documents.edit'))
 AND iam.knowledge_access(s.collection_id,writing)
 AND (cardinality(s.allowed_users)=0 OR nullif(current_setting('iam.actor_id',true),'')::uuid=ANY(s.allowed_users)))
$$;
ALTER POLICY source_insert ON rag.sources WITH CHECK(current_setting('iam.operation',true)='project.configure' AND iam.knowledge_access(collection_id,true));
ALTER POLICY source_update ON rag.sources USING(current_setting('iam.operation',true)='project.configure' AND iam.knowledge_access(collection_id,true)) WITH CHECK(current_setting('iam.operation',true)='project.configure' AND iam.knowledge_access(collection_id,true));
COMMIT;
