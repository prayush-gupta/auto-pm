BEGIN;
CREATE SCHEMA journey;
REVOKE ALL ON SCHEMA journey FROM PUBLIC;

CREATE TABLE journey.project_config (
 project_id bigint PRIMARY KEY CHECK (project_id > 0),
 structure_mode text NOT NULL DEFAULT 'collaborative' CHECK (structure_mode IN ('collaborative','autonomous')),
 max_research_rounds integer NOT NULL DEFAULT 2 CHECK (max_research_rounds >= 0),
 max_regroom_cycles integer NOT NULL DEFAULT 3 CHECK (max_regroom_cycles > 0),
 similarity_model text,
 similarity_threshold numeric NOT NULL DEFAULT 0.85 CHECK (similarity_threshold BETWEEN 0 AND 1),
 same_section_threshold numeric NOT NULL DEFAULT 0.75 CHECK (same_section_threshold BETWEEN 0 AND 1),
 allow_agent_sync_requests boolean NOT NULL DEFAULT true
);
CREATE TABLE journey.project_actors (
 project_id bigint REFERENCES journey.project_config, login name NOT NULL,
 actor_type text NOT NULL CHECK (actor_type IN ('human','agent')),
 PRIMARY KEY(project_id,login)
);
CREATE TABLE journey.ideas (
 project_id bigint REFERENCES journey.project_config, id uuid NOT NULL, version integer NOT NULL,
 state text NOT NULL, draft jsonb NOT NULL, PRIMARY KEY(project_id,id)
);
CREATE TABLE journey.state_transitions (
 step text PRIMARY KEY, from_state text NOT NULL, to_state text NOT NULL, human_only boolean NOT NULL
);
INSERT INTO journey.state_transitions VALUES
 ('create','absent','drafting',false),('save','drafting','drafting',false),
 ('submit','drafting','outline_pending_approval',false),
 ('request_edits','outline_pending_approval','drafting',true),
 ('approve','outline_pending_approval','outline_approved',true);
CREATE TABLE journey.processed_events (
 project_id bigint NOT NULL, idea_id uuid NOT NULL, step text NOT NULL, expected_version integer NOT NULL,
 request jsonb NOT NULL, receipt jsonb NOT NULL, actor name NOT NULL, recorded_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(project_id,idea_id,step,expected_version)
);
CREATE TABLE journey.outline_versions (
 project_id bigint NOT NULL, idea_id uuid NOT NULL, version integer NOT NULL, snapshot jsonb NOT NULL,
 approved_by name NOT NULL, approved_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(project_id,idea_id,version), FOREIGN KEY(project_id,idea_id) REFERENCES journey.ideas
);
CREATE FUNCTION journey.immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'Append-only history'; END $$;
CREATE TRIGGER immutable_outline BEFORE UPDATE OR DELETE OR TRUNCATE ON journey.outline_versions
 FOR EACH STATEMENT EXECUTE FUNCTION journey.immutable();
CREATE TRIGGER immutable_history BEFORE UPDATE OR DELETE OR TRUNCATE ON journey.processed_events
 FOR EACH STATEMENT EXECUTE FUNCTION journey.immutable();

CREATE FUNCTION journey.apply_outline(req jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,journey AS $$
DECLARE
 project bigint := (req->>'project_id')::bigint;
 idea uuid := (req->>'idea_id')::uuid;
 rev integer := (req->>'expected_version')::integer;
 action text := req->>'step';
 role_type text;
 rule journey.state_transitions;
 prior journey.processed_events;
 current_idea journey.ideas;
 content jsonb;
 answer jsonb;
BEGIN
 SELECT actor_type INTO STRICT role_type FROM journey.project_actors WHERE project_id=project AND login=session_user;
 SELECT * INTO STRICT rule FROM journey.state_transitions WHERE step=action;
 IF rule.human_only AND role_type <> 'human' THEN RAISE EXCEPTION 'Human decision required'; END IF;
 IF rev IS NULL OR rev<0 OR idea IS NULL THEN RAISE EXCEPTION 'Missing idea identity or revision'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(project::text||':'||idea::text,0));
 SELECT * INTO prior FROM journey.processed_events WHERE project_id=project AND idea_id=idea AND step=action AND expected_version=rev;
 IF FOUND THEN
   IF prior.request<>req OR prior.actor<>session_user THEN RAISE EXCEPTION 'Conflicting replay'; END IF;
   RETURN prior.receipt;
 END IF;
 SELECT * INTO current_idea FROM journey.ideas WHERE project_id=project AND id=idea FOR UPDATE;
 IF coalesce(current_idea.version,0)<>rev OR coalesce(current_idea.state,'absent')<>rule.from_state THEN
   RAISE EXCEPTION 'Stale revision or invalid transition';
 END IF;
 IF action IN ('create','save') THEN
   content:=req->'draft';
   IF jsonb_typeof(content) IS DISTINCT FROM 'object' OR coalesce(trim(content->>'goal'),'')='' THEN
     RAISE EXCEPTION 'Draft requires a goal';
   END IF;
 ELSE
   IF req ? 'draft' THEN RAISE EXCEPTION 'Save edits before submitting or approving'; END IF;
   content:=current_idea.draft;
 END IF;
 INSERT INTO journey.ideas VALUES(project,idea,rev+1,rule.to_state,content)
 ON CONFLICT(project_id,id) DO UPDATE SET version=excluded.version,state=excluded.state,draft=excluded.draft;
 IF action='approve' THEN INSERT INTO journey.outline_versions(project_id,idea_id,version,snapshot,approved_by)
   VALUES(project,idea,rev+1,content,session_user); END IF;
 answer:=jsonb_build_object('project_id',project,'idea_id',idea,'version',rev+1,'state',rule.to_state);
 INSERT INTO journey.processed_events(project_id,idea_id,step,expected_version,request,receipt,actor)
 VALUES(project,idea,action,rev,req,answer,session_user);
 RETURN answer;
END $$;
REVOKE ALL ON FUNCTION journey.apply_outline(jsonb) FROM PUBLIC;
COMMIT;
