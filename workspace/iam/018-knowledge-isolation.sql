BEGIN;
CREATE TABLE iam.knowledge_collections(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),project_id uuid NOT NULL REFERENCES pm_workspace.features(id),name text NOT NULL);
CREATE TABLE iam.knowledge_shares(collection_id uuid NOT NULL REFERENCES iam.knowledge_collections(id),project_id uuid NOT NULL REFERENCES pm_workspace.features(id),authorized_by uuid NOT NULL REFERENCES pm_workspace.users(identity_id),revoked_at timestamptz,PRIMARY KEY(collection_id,project_id));
CREATE TABLE iam.knowledge_documents(collection_id uuid NOT NULL REFERENCES iam.knowledge_collections(id),id text NOT NULL,revision text NOT NULL,content text NOT NULL,embedding jsonb NOT NULL,model_identity text NOT NULL,allowed_users uuid[] NOT NULL DEFAULT '{}',PRIMARY KEY(collection_id,id));
CREATE TABLE iam.execution_memory(execution_id uuid NOT NULL REFERENCES iam.execution_authorizations(id),user_id uuid NOT NULL REFERENCES pm_workspace.users(identity_id),service_id uuid NOT NULL REFERENCES pm_workspace.users(identity_id),project_id uuid NOT NULL REFERENCES pm_workspace.features(id),id text NOT NULL,content jsonb NOT NULL,PRIMARY KEY(execution_id,id));
GRANT SELECT ON iam.knowledge_collections,iam.knowledge_shares TO iam_authority;
CREATE FUNCTION iam.knowledge_access(collection uuid,write_access boolean) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT iam.normal_operation_allowed() AND EXISTS(SELECT 1 FROM iam.knowledge_collections c
 WHERE c.id=collection AND iam.scoped_project_access(nullif(current_setting('iam.project_id',true),'')::uuid,write_access)
 AND (c.project_id::text=current_setting('iam.project_id',true) OR NOT write_access AND EXISTS(
 SELECT 1 FROM iam.knowledge_shares s WHERE s.collection_id=c.id AND s.project_id::text=current_setting('iam.project_id',true) AND s.revoked_at IS NULL)))
$$;
GRANT CREATE ON SCHEMA iam TO iam_authority;
ALTER FUNCTION iam.knowledge_access(uuid,boolean) OWNER TO iam_authority;
REVOKE CREATE ON SCHEMA iam FROM iam_authority;
REVOKE ALL ON FUNCTION iam.knowledge_access(uuid,boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION iam.knowledge_access(uuid,boolean) TO iam_application,iam_worker;
DO $$ DECLARE t text; BEGIN FOREACH t IN ARRAY ARRAY['knowledge_collections','knowledge_shares','knowledge_documents','execution_memory'] LOOP
 EXECUTE format('ALTER TABLE iam.%I ENABLE ROW LEVEL SECURITY',t);
 EXECUTE format('ALTER TABLE iam.%I FORCE ROW LEVEL SECURITY',t);
 EXECUTE format('REVOKE ALL ON iam.%I FROM PUBLIC',t);
END LOOP; END $$;
CREATE POLICY knowledge_authority ON iam.knowledge_collections FOR SELECT TO iam_authority USING(true);
CREATE POLICY knowledge_share_authority ON iam.knowledge_shares FOR SELECT TO iam_authority USING(true);
CREATE POLICY knowledge_collection_read ON iam.knowledge_collections FOR SELECT TO iam_application,iam_worker USING(iam.knowledge_access(id,false));
CREATE POLICY knowledge_document_read ON iam.knowledge_documents FOR SELECT TO iam_application,iam_worker USING(iam.knowledge_access(collection_id,false) AND (cardinality(allowed_users)=0 OR nullif(current_setting('iam.actor_id',true),'')::uuid=ANY(allowed_users)));
CREATE POLICY knowledge_document_write ON iam.knowledge_documents FOR INSERT TO iam_application,iam_worker WITH CHECK(iam.knowledge_access(collection_id,true) AND (cardinality(allowed_users)=0 OR nullif(current_setting('iam.actor_id',true),'')::uuid=ANY(allowed_users)));
CREATE POLICY knowledge_document_update ON iam.knowledge_documents FOR UPDATE TO iam_application,iam_worker USING(iam.knowledge_access(collection_id,true) AND (cardinality(allowed_users)=0 OR nullif(current_setting('iam.actor_id',true),'')::uuid=ANY(allowed_users))) WITH CHECK(iam.knowledge_access(collection_id,true));
CREATE FUNCTION iam.memory_access(execution uuid,actor uuid,service uuid,project uuid,write_access boolean) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT execution::text=current_setting('iam.execution_id',true) AND actor::text=current_setting('iam.actor_id',true)
 AND iam.scoped_project_access(project,write_access) AND EXISTS(SELECT 1 FROM iam.execution_authorizations e
 JOIN pm_workspace.users u ON u.identity_id=e.user_id JOIN pm_workspace.users s ON s.identity_id=e.service_id
 WHERE e.id=execution AND e.user_id=actor AND e.service_id=service AND e.project_id=project
 AND e.revoked_at IS NULL AND e.expires_at>statement_timestamp() AND e.authorization_version=u.authorization_version
 AND u.lifecycle='active' AND s.lifecycle='active')
$$;
GRANT CREATE ON SCHEMA iam TO iam_authority;
ALTER FUNCTION iam.memory_access(uuid,uuid,uuid,uuid,boolean) OWNER TO iam_authority;
REVOKE CREATE ON SCHEMA iam FROM iam_authority;
REVOKE ALL ON FUNCTION iam.memory_access(uuid,uuid,uuid,uuid,boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION iam.memory_access(uuid,uuid,uuid,uuid,boolean) TO iam_application,iam_worker;
CREATE POLICY execution_memory_scope ON iam.execution_memory TO iam_application,iam_worker
 USING(iam.memory_access(execution_id,user_id,service_id,project_id,false))
 WITH CHECK(iam.memory_access(execution_id,user_id,service_id,project_id,true));
GRANT SELECT ON iam.knowledge_collections,iam.knowledge_documents TO iam_application,iam_worker;
GRANT INSERT,UPDATE ON iam.knowledge_documents TO iam_application,iam_worker;
GRANT SELECT,INSERT,UPDATE ON iam.execution_memory TO iam_application,iam_worker;
COMMIT;
