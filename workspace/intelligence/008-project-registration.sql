BEGIN;
-- Only canonical IAM projects can enroll. This trigger registers metadata and
-- makes the source due; indexing still needs separately approved authority.
CREATE FUNCTION rag.register_project() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE collection uuid;
BEGIN
 IF NEW.workspace_id IS NULL THEN RETURN NEW; END IF;
 INSERT INTO iam.knowledge_collections(project_id,name) VALUES(NEW.id,'Auto-RAG') RETURNING id INTO collection;
 INSERT INTO rag.sources(collection_id,kind,external_id,binding,state,interval_seconds)
 VALUES(collection,'autopm',NEW.id::text,'autopm:'||NEW.id::text,'active',10800);
 INSERT INTO iam.resource_responsibilities(project_id,kind,resource_id,version)
 VALUES(NEW.id,'knowledge_collection',collection::text,'1');
 RETURN NEW;
END $$;
GRANT CREATE ON SCHEMA rag TO iam_provisioner;
ALTER FUNCTION rag.register_project() OWNER TO iam_provisioner;
REVOKE CREATE ON SCHEMA rag FROM iam_provisioner;
REVOKE ALL ON FUNCTION rag.register_project() FROM PUBLIC;
CREATE TRIGGER rag_project_created AFTER INSERT ON pm_workspace.features FOR EACH ROW EXECUTE FUNCTION rag.register_project();
COMMIT;
