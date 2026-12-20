BEGIN;
CREATE OR REPLACE FUNCTION rag.update_project_state() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 INSERT INTO rag.project_states(project_id,archived) VALUES(NEW.id,coalesce(NEW.content->'archived'='true'::jsonb,false))
 ON CONFLICT(project_id) DO UPDATE SET archived=excluded.archived;
 UPDATE rag.sources s SET next_sync=least(s.next_sync,now()) FROM iam.knowledge_collections c WHERE c.id=s.collection_id AND c.project_id=NEW.id;
 RETURN NEW;
END $$;
DROP TRIGGER rag_project_state_changed ON pm_workspace.features;
CREATE TRIGGER rag_project_state_changed AFTER INSERT OR UPDATE OF content,state ON pm_workspace.features FOR EACH ROW EXECUTE FUNCTION rag.update_project_state();
COMMIT;
