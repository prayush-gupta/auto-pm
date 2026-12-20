BEGIN;
CREATE TABLE journey.pages (
 project_id bigint REFERENCES journey.project_config, outline_id uuid NOT NULL, revision text NOT NULL,
 reviewed_revision text, sync_state text NOT NULL DEFAULT 'in_sync', deleted_in_outline boolean NOT NULL DEFAULT false,
 requested_revision text, PRIMARY KEY(project_id,outline_id)
);
CREATE TABLE journey.outline_users (
 project_id bigint REFERENCES journey.project_config, outline_id uuid NOT NULL, kind text NOT NULL CHECK(kind IN ('bot','requester')),
 PRIMARY KEY(project_id,outline_id)
);
CREATE TABLE journey.sync_log (
 project_id bigint NOT NULL, event_id text NOT NULL, page_id uuid NOT NULL, request jsonb NOT NULL, outcome text NOT NULL,
 recorded_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(project_id,event_id)
);
CREATE TRIGGER immutable_sync_event BEFORE UPDATE OR DELETE OR TRUNCATE ON journey.sync_log
 FOR EACH STATEMENT EXECUTE FUNCTION journey.immutable();
CREATE TABLE journey.sync_limits (
 project_id bigint PRIMARY KEY REFERENCES journey.project_config,
 max_per_hour integer NOT NULL DEFAULT 6 CHECK(max_per_hour>0)
);
-- Only the authenticated webhook/poll adapter may execute this function.
CREATE FUNCTION journey.page_event(p bigint, page uuid, event_key text, event jsonb) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,journey AS $$
DECLARE pg journey.pages; prior journey.sync_log; outcome text; kind text; count_recent integer;
BEGIN
 IF coalesce(trim(event_key),'')='' THEN RAISE EXCEPTION 'Missing event ID'; END IF;
 IF NOT EXISTS(SELECT 1 FROM journey.project_actors WHERE login=session_user AND project_id=p AND actor_type='agent')
 THEN RAISE EXCEPTION 'Unauthorized adapter'; END IF;
 SELECT * INTO STRICT pg FROM journey.pages WHERE project_id=p AND outline_id=page FOR UPDATE;
 SELECT * INTO prior FROM journey.sync_log WHERE project_id=p AND event_id=event_key;
 IF FOUND THEN
   IF prior.page_id<>page OR prior.request<>event THEN RAISE EXCEPTION 'Conflicting event'; END IF;
   RETURN prior.outcome;
 END IF;
 CASE event->>'kind'
 WHEN 'revision' THEN
  IF coalesce(event->>'revision','')='' THEN RAISE EXCEPTION 'Missing current revision'; END IF;
  UPDATE journey.pages SET revision=event->>'revision',
   sync_state=CASE WHEN sync_state IN ('sync_requested','analyzed') THEN sync_state
      WHEN reviewed_revision IS DISTINCT FROM event->>'revision' THEN 'change_detected' ELSE 'in_sync' END
   WHERE project_id=p AND outline_id=page;
  outcome:='revision_recorded';
 WHEN 'deleted' THEN
  UPDATE journey.pages SET deleted_in_outline=true WHERE project_id=p AND outline_id=page;
  outcome:='alert_missing_page';
 WHEN 'comment','agent_request' THEN
  IF event->>'kind'='agent_request' THEN
   SELECT CASE WHEN allow_agent_sync_requests THEN 'requester' ELSE 'disabled' END INTO kind FROM journey.project_config WHERE project_id=p;
  ELSE
  IF event_key IS DISTINCT FROM 'comment:'||(event->>'comment_id') THEN RAISE EXCEPTION 'Use stable comment ID'; END IF;
  SELECT u.kind INTO kind FROM journey.outline_users u WHERE u.project_id=p AND u.outline_id=(event->>'author')::uuid;
  END IF;
  IF kind='bot' OR (event->>'kind'='comment' AND coalesce(event->>'text','') !~ '^/sync([[:space:]]|$)') THEN outcome:='ignored';
  ELSIF kind IS DISTINCT FROM 'requester' THEN outcome:='declined';
  ELSIF pg.deleted_in_outline THEN outcome:='alert_missing_page';
  ELSIF pg.sync_state IN ('sync_requested','analyzed') THEN outcome:='coalesced';
  ELSE
   SELECT count(*) INTO count_recent FROM journey.sync_log l WHERE l.project_id=p AND l.page_id=page
    AND l.outcome='requested' AND l.recorded_at>now()-interval '1 hour';
   IF count_recent>=coalesce((SELECT max_per_hour FROM journey.sync_limits WHERE project_id=p),6) THEN outcome:='alert_rate_limit';
   ELSE UPDATE journey.pages SET sync_state='sync_requested',requested_revision=revision WHERE project_id=p AND outline_id=page;
    outcome:='requested';
   END IF;
  END IF;
 ELSE RAISE EXCEPTION 'Unknown page event';
 END CASE;
 INSERT INTO journey.sync_log(project_id,event_id,page_id,request,outcome) VALUES(p,event_key,page,event,outcome);
 RETURN outcome;
END $$;
REVOKE ALL ON FUNCTION journey.page_event(bigint,uuid,text,jsonb) FROM PUBLIC;
COMMIT;
