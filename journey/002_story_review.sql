BEGIN;
CREATE TABLE journey.stories (
 project_id bigint REFERENCES journey.project_config, id uuid NOT NULL, wp_id bigint NOT NULL,
 state text NOT NULL DEFAULT 'published', revision integer NOT NULL DEFAULT 0,
 approved_revision integer, draft jsonb NOT NULL DEFAULT '{}', stale boolean NOT NULL DEFAULT false,
 research_rounds integer NOT NULL DEFAULT 0, grooming_revisions integer NOT NULL DEFAULT 0,
 human_clarifications integer NOT NULL DEFAULT 0, regroom_cycles integer NOT NULL DEFAULT 0,
 attention boolean NOT NULL DEFAULT false, PRIMARY KEY(project_id,id), UNIQUE(wp_id)
);
CREATE TABLE journey.story_findings (
 project_id bigint NOT NULL, story_id uuid NOT NULL, finding_id uuid NOT NULL, source_section text NOT NULL,
 critical boolean NOT NULL, resolved boolean NOT NULL DEFAULT false,
 PRIMARY KEY(project_id,story_id,finding_id), FOREIGN KEY(project_id,story_id) REFERENCES journey.stories
);
CREATE TABLE journey.story_versions (
 project_id bigint NOT NULL, story_id uuid NOT NULL, revision integer NOT NULL, snapshot jsonb NOT NULL,
 approved_by name NOT NULL, supersedes integer, PRIMARY KEY(project_id,story_id,revision),
 FOREIGN KEY(project_id,story_id) REFERENCES journey.stories
);
CREATE TRIGGER immutable_story BEFORE UPDATE OR DELETE OR TRUNCATE ON journey.story_versions
 FOR EACH STATEMENT EXECUTE FUNCTION journey.immutable();
CREATE TABLE journey.story_events (
 project_id bigint NOT NULL, story_id uuid NOT NULL, revision integer NOT NULL, request jsonb NOT NULL,
 actor name NOT NULL, receipt jsonb NOT NULL, recorded_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(project_id,story_id,revision)
);
CREATE TRIGGER immutable_story_event BEFORE UPDATE OR DELETE OR TRUNCATE ON journey.story_events
 FOR EACH STATEMENT EXECUTE FUNCTION journey.immutable();
CREATE FUNCTION journey.review_story(req jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,journey AS $$
DECLARE
 p bigint := (req->>'project_id')::bigint; sid uuid := (req->>'story_id')::uuid;
 rev integer := (req->>'expected_version')::integer; step text := req->>'step';
 who text; s journey.stories; cfg journey.project_config; old journey.story_events; result jsonb;
BEGIN
 SELECT actor_type INTO STRICT who FROM journey.project_actors WHERE project_id=p AND login=session_user;
 SELECT * INTO STRICT s FROM journey.stories WHERE project_id=p AND id=sid FOR UPDATE;
 SELECT * INTO STRICT cfg FROM journey.project_config WHERE project_id=p;
 SELECT * INTO old FROM journey.story_events WHERE project_id=p AND story_id=sid AND revision=rev;
 IF FOUND THEN
  IF old.request<>req OR old.actor<>session_user THEN RAISE EXCEPTION 'Conflicting replay'; END IF;
  RETURN old.receipt;
 END IF;
 IF rev IS DISTINCT FROM s.revision THEN RAISE EXCEPTION 'Stale story revision'; END IF;
 IF step IN ('approve','reject','request_changes','answer') AND who<>'human' THEN RAISE EXCEPTION 'Human decision required'; END IF;
 CASE
 WHEN step='start' AND s.state IN ('published','changes_requested') AND NOT s.attention THEN s.state:='grooming';
 WHEN step='research' AND s.state='grooming' AND s.research_rounds<cfg.max_research_rounds AND trim(coalesce(req->>'question',''))<>'' THEN
  s.research_rounds:=s.research_rounds+1;
 WHEN step='ask' AND s.state='grooming' AND jsonb_typeof(req->'questions')='array' AND jsonb_array_length(req->'questions')>0 THEN
  s.state:='needs_human_input';
 WHEN step='answer' AND s.state='needs_human_input' AND trim(coalesce(req->>'answer',''))<>'' THEN
  s.state:='grooming'; s.human_clarifications:=s.human_clarifications+1;
 WHEN step='submit' AND s.state='grooming' AND jsonb_typeof(req->'draft')='object'
  AND jsonb_typeof(req->'draft'->'acceptance_criteria')='array' AND jsonb_array_length(req->'draft'->'acceptance_criteria')>0
  AND jsonb_typeof(req->'draft'->'source_sections')='array' AND jsonb_array_length(req->'draft'->'source_sections')>0 THEN
  s.state:='pending_story_approval'; s.draft:=req->'draft'; s.grooming_revisions:=s.grooming_revisions+1;
 WHEN step='request_changes' AND s.state='pending_story_approval' AND trim(coalesce(req->>'reason',''))<>'' THEN
  s.state:='changes_requested'; s.regroom_cycles:=s.regroom_cycles+1; s.attention:=s.regroom_cycles>=cfg.max_regroom_cycles;
 WHEN step IN ('approve','reject') AND (s.state='pending_story_approval' OR (s.state='changes_requested' AND s.attention)) THEN
  IF step='reject' THEN
   IF trim(coalesce(req->>'reason',''))='' THEN RAISE EXCEPTION 'Rejection reason required'; END IF;
   s.state:='rejected';
  ELSE
   IF EXISTS(SELECT 1 FROM journey.story_findings WHERE project_id=p AND story_id=sid AND critical AND NOT resolved)
    THEN RAISE EXCEPTION 'Critical findings require resolution'; END IF;
   INSERT INTO journey.story_versions VALUES(p,sid,rev+1,s.draft,session_user,s.approved_revision);
   s.approved_revision:=rev+1; s.state:='ready_for_dev';
  END IF;
 ELSE RAISE EXCEPTION 'Invalid story transition';
 END CASE;
 UPDATE journey.stories SET state=s.state,revision=rev+1,approved_revision=s.approved_revision,draft=s.draft,
 research_rounds=s.research_rounds,grooming_revisions=s.grooming_revisions,human_clarifications=s.human_clarifications,
 regroom_cycles=s.regroom_cycles,attention=s.attention WHERE project_id=p AND id=sid;
 result:=jsonb_build_object('story_id',sid,'version',rev+1,'state',s.state,'requires_attention',s.attention);
 INSERT INTO journey.story_events(project_id,story_id,revision,request,actor,receipt) VALUES(p,sid,rev,req,session_user,result);
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION journey.review_story(jsonb) FROM PUBLIC;
COMMIT;
