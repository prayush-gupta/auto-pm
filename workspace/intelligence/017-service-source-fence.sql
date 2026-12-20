BEGIN;
-- documents.edit authorizes synchronization, never source administration.
CREATE FUNCTION rag.fence_service_source_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF current_setting('iam.operation',true)='documents.edit'
  AND (to_jsonb(NEW)-ARRAY['cursor','last_success','next_sync','last_error'])
   IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['cursor','last_success','next_sync','last_error'])
 THEN RAISE EXCEPTION 'Signed source synchronization cannot change source configuration'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER rag_service_source_fence BEFORE UPDATE ON rag.sources
 FOR EACH ROW EXECUTE FUNCTION rag.fence_service_source_update();
COMMIT;
