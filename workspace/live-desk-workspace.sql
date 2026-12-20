-- Capture low-frequency Workspace operations atomically with their existing audit events.
-- This is an adapter, not a second scheduler or execution registry.
BEGIN;
CREATE OR REPLACE FUNCTION pm_live.capture_workspace_event() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pm_live AS $$
DECLARE kind text; envelope jsonb;
BEGIN
 IF NEW.project IS NULL THEN RETURN NEW; END IF;
 kind:=CASE
 WHEN NEW.action IN ('Operation stopped','Operation failed') THEN 'execution.failed'
 WHEN NEW.action LIKE 'Started %' THEN 'execution.started'
 WHEN NEW.action LIKE 'Approved %' THEN 'approval.resolved'
 WHEN NEW.action LIKE 'Published %' THEN 'document.saved'
 WHEN NEW.action LIKE 'Saved %' THEN 'document.saved'
 WHEN NEW.action LIKE 'Completed %' THEN 'execution.completed'
 ELSE NULL END;
 IF kind IS NULL THEN RETURN NEW;END IF;
 envelope:=jsonb_build_object('event_uid','workspace:'||NEW.id,'project_id',NEW.project,
 'activity_id','workspace:'||coalesce(NEW.detail->>'operationId',NEW.detail->>'runId',NEW.id::text),'source','workspace','type',kind,'occurred_at',NEW.at,
 'payload',jsonb_build_object('summary',CASE
 WHEN kind='execution.started' THEN 'Project work started.'
 WHEN kind='execution.completed' THEN 'Project work completed.'
 WHEN kind='execution.failed' THEN 'Project work could not finish. Review the affected work and its recovery options.'
 WHEN kind='approval.resolved' THEN 'A review decision was recorded in the project workflow.'
 ELSE 'A project document was saved.' END));
 INSERT INTO pm_live.outbox(id,project_id,envelope) VALUES('workspace:'||NEW.id,NEW.project,envelope) ON CONFLICT DO NOTHING;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION pm_live.capture_workspace_event() FROM PUBLIC;
DROP TRIGGER IF EXISTS live_desk_workspace_event ON pm_workspace.events;
CREATE TRIGGER live_desk_workspace_event AFTER INSERT ON pm_workspace.events FOR EACH ROW EXECUTE FUNCTION pm_live.capture_workspace_event();
REVOKE UPDATE,DELETE ON pm_live.events,pm_live.artifacts FROM autopm_p3_reviewer,autopm_p3_agent;
COMMIT;
