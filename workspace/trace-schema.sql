-- Apply as the owner after both the journey and workspace schemas.
BEGIN;
CREATE TABLE IF NOT EXISTS pm_workspace.trace_outbox (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 source text NOT NULL, action text NOT NULL, project text, source_key text,
 at timestamptz NOT NULL DEFAULT clock_timestamp(), metadata jsonb NOT NULL DEFAULT '{}'
);
CREATE TABLE IF NOT EXISTS pm_workspace.trace_install (version integer PRIMARY KEY);
GRANT SELECT,INSERT,DELETE ON pm_workspace.trace_outbox TO autopm_p3_reviewer;
GRANT USAGE ON SEQUENCE pm_workspace.trace_outbox_id_seq TO autopm_p3_reviewer;

CREATE OR REPLACE FUNCTION pm_workspace.capture_activity() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 INSERT INTO pm_workspace.trace_outbox(source,action,project,source_key,at)
 VALUES('workspace',NEW.action,NEW.project::text,NEW.id::text,NEW.at);
 RETURN NULL;
END $$;
CREATE OR REPLACE TRIGGER trace_activity AFTER INSERT ON pm_workspace.events
 FOR EACH ROW EXECUTE FUNCTION pm_workspace.capture_activity();

CREATE OR REPLACE FUNCTION pm_workspace.capture_journey() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE r jsonb; meta jsonb; project_key text;
BEGIN
 IF TG_OP='DELETE' THEN r=to_jsonb(OLD); ELSE r=to_jsonb(NEW); END IF;
 project_key=coalesce(r->>'idea_id',CASE WHEN TG_TABLE_NAME='ideas' THEN r->>'id' END);
 IF project_key IS NULL AND TG_TABLE_NAME IN ('pages','sync_log') THEN
   SELECT idea_id::text INTO project_key FROM journey.document_plans
   WHERE document_id=coalesce(r->>'outline_id',r->>'page_id')::uuid AND project_id=(r->>'project_id')::bigint;
 END IF;
 meta=jsonb_strip_nulls(jsonb_build_object('openproject.project_id',r->>'project_id',
 'autopm.story_id',coalesce(r->>'story_id',CASE WHEN TG_TABLE_NAME='stories' THEN r->>'id' END),
 'autopm.document_id',coalesce(r->>'document_id',r->>'outline_id',r->>'page_id'),
 'autopm.step',coalesce(r->>'step',CASE WHEN TG_TABLE_NAME='story_events' THEN r->'request'->>'step' END),
 'autopm.change',TG_OP));
 INSERT INTO pm_workspace.trace_outbox(source,action,project,metadata)
 VALUES('journey',TG_TABLE_NAME,project_key,meta);
 RETURN NULL;
END $$;
DO $$
DECLARE t text;
BEGIN
 FOREACH t IN ARRAY ARRAY['ideas','processed_events','outline_versions','stories','story_findings','story_versions',
 'story_events','pages','sync_log','structure_versions','structure_decisions','structure_checks','document_plans',
 'project_config','project_actors','outline_users','outline_bindings','sync_limits','state_transitions'] LOOP
 EXECUTE format('CREATE OR REPLACE TRIGGER trace_change AFTER INSERT OR UPDATE OR DELETE ON journey.%I FOR EACH ROW EXECUTE FUNCTION pm_workspace.capture_journey()',t);
 END LOOP;
 IF EXISTS(SELECT 1 FROM pm_workspace.trace_install WHERE version=1) THEN RETURN; END IF;
 INSERT INTO pm_workspace.trace_outbox(source,action,project,source_key,at)
 SELECT 'workspace',action,project::text,id::text,at FROM pm_workspace.events;
 INSERT INTO pm_workspace.trace_outbox(source,action,project,at,metadata)
 SELECT 'journey','processed_events',idea_id::text,recorded_at,jsonb_build_object('autopm.step',step,'openproject.project_id',project_id) FROM journey.processed_events
 UNION ALL SELECT 'journey','story_events',NULL,recorded_at,jsonb_build_object('autopm.story_id',story_id,'openproject.project_id',project_id,'autopm.step',request->>'step') FROM journey.story_events
 UNION ALL SELECT 'journey','sync_log',p.idea_id::text,l.recorded_at,jsonb_build_object('autopm.document_id',l.page_id,'openproject.project_id',l.project_id) FROM journey.sync_log l LEFT JOIN journey.document_plans p ON p.document_id=l.page_id AND p.project_id=l.project_id
 UNION ALL SELECT 'journey','structure_decisions',idea_id::text,at,jsonb_build_object('autopm.step',step,'openproject.project_id',project_id) FROM journey.structure_decisions
 UNION ALL SELECT 'journey','outline_versions',idea_id::text,approved_at,jsonb_build_object('openproject.project_id',project_id) FROM journey.outline_versions;
 INSERT INTO pm_workspace.trace_install VALUES(1);
END $$;
COMMIT;
