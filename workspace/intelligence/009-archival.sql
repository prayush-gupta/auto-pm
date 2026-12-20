BEGIN;
CREATE TABLE rag.project_states(project_id uuid PRIMARY KEY REFERENCES pm_workspace.features(id) ON DELETE CASCADE,archived boolean NOT NULL);
ALTER TABLE rag.project_states ENABLE ROW LEVEL SECURITY;
ALTER TABLE rag.project_states FORCE ROW LEVEL SECURITY;
GRANT USAGE ON SCHEMA rag TO iam_authority;
GRANT SELECT ON rag.project_states TO iam_authority;
GRANT SELECT,INSERT,UPDATE ON rag.project_states TO iam_provisioner;
CREATE POLICY state_authority ON rag.project_states FOR SELECT TO iam_authority USING(true);
CREATE POLICY state_control ON rag.project_states TO iam_provisioner USING(true) WITH CHECK(true);
INSERT INTO rag.project_states SELECT id,coalesce(content->'archived'='true'::jsonb,false) FROM pm_workspace.features;
CREATE FUNCTION rag.update_project_state() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 INSERT INTO rag.project_states(project_id,archived) VALUES(NEW.id,coalesce(NEW.content->'archived'='true'::jsonb,false))
 ON CONFLICT(project_id) DO UPDATE SET archived=excluded.archived;
 RETURN NEW;
END $$;
CREATE FUNCTION rag.collection_active(collection uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT EXISTS(SELECT 1 FROM iam.knowledge_collections c JOIN rag.project_states owner_state ON owner_state.project_id=c.project_id
 JOIN rag.project_states requested_state ON requested_state.project_id=nullif(current_setting('iam.project_id',true),'')::uuid
 WHERE c.id=collection AND NOT owner_state.archived AND NOT requested_state.archived)
$$;
GRANT CREATE ON SCHEMA rag TO iam_provisioner,iam_authority;
ALTER FUNCTION rag.update_project_state() OWNER TO iam_provisioner;
ALTER FUNCTION rag.collection_active(uuid) OWNER TO iam_authority;
REVOKE CREATE ON SCHEMA rag FROM iam_provisioner,iam_authority;
REVOKE ALL ON FUNCTION rag.update_project_state(),rag.collection_active(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION rag.collection_active(uuid) TO iam_application,iam_worker;
CREATE TRIGGER rag_project_state_changed AFTER INSERT OR UPDATE OF content ON pm_workspace.features FOR EACH ROW EXECUTE FUNCTION rag.update_project_state();
ALTER POLICY source_read ON rag.sources USING(rag.collection_active(collection_id) AND iam.knowledge_access(collection_id,false) AND (cardinality(allowed_users)=0 OR nullif(current_setting('iam.actor_id',true),'')::uuid=ANY(allowed_users)));
COMMIT;
