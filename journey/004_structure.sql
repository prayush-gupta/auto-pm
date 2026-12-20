BEGIN;
CREATE TABLE journey.structure_versions (
 project_id bigint NOT NULL, idea_id uuid NOT NULL, version int NOT NULL CHECK(version>0),
 proposal jsonb NOT NULL, author name NOT NULL, PRIMARY KEY(project_id,idea_id,version),
 FOREIGN KEY(project_id,idea_id) REFERENCES journey.ideas
);
CREATE TABLE journey.structure_decisions (
 project_id bigint NOT NULL, idea_id uuid NOT NULL, version int NOT NULL, step text NOT NULL,
 actor name NOT NULL, delegate name, at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(project_id,idea_id,version,step), FOREIGN KEY(project_id,idea_id,version) REFERENCES journey.structure_versions
);
CREATE TABLE journey.structure_checks (
 project_id bigint NOT NULL, idea_id uuid NOT NULL, version int NOT NULL, verdict jsonb NOT NULL,
 PRIMARY KEY(project_id,idea_id,version), FOREIGN KEY(project_id,idea_id,version) REFERENCES journey.structure_versions
);
DO $$ DECLARE t text; BEGIN
 FOREACH t IN ARRAY ARRAY['structure_versions','structure_decisions','structure_checks'] LOOP
 EXECUTE format('CREATE TRIGGER immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON journey.%I FOR EACH STATEMENT EXECUTE FUNCTION journey.immutable()',t);
 END LOOP;
END $$;
CREATE FUNCTION journey.structure_command(req jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,journey AS $$
DECLARE p bigint:=(req->>'project_id')::bigint; i uuid:=(req->>'idea_id')::uuid;
 v integer:=(req->>'version')::integer; action text:=req->>'step'; who text; current_version integer;
 target name:=req->>'delegate'; prior journey.structure_decisions; baseline journey.structure_versions;
BEGIN
 SELECT actor_type INTO STRICT who FROM journey.project_actors WHERE project_id=p AND login=session_user;
 PERFORM 1 FROM journey.ideas WHERE project_id=p AND id=i FOR UPDATE;
 IF NOT FOUND OR NOT EXISTS(SELECT 1 FROM journey.outline_versions WHERE project_id=p AND idea_id=i)
 THEN RAISE EXCEPTION 'Approve outline first'; END IF;
 SELECT max(version) INTO current_version FROM journey.structure_versions WHERE project_id=p AND idea_id=i;
 SELECT * INTO prior FROM journey.structure_decisions WHERE project_id=p AND idea_id=i AND version=v AND step=action;
 IF FOUND THEN
  IF prior.actor<>session_user OR prior.delegate IS DISTINCT FROM target THEN RAISE EXCEPTION 'Conflicting replay'; END IF;
  IF action='propose' AND (SELECT proposal FROM journey.structure_versions WHERE project_id=p AND idea_id=i AND version=v) IS DISTINCT FROM req->'proposal' THEN RAISE EXCEPTION 'Conflicting proposal'; END IF;
 ELSIF EXISTS(SELECT 1 FROM journey.structure_decisions WHERE project_id=p AND idea_id=i AND step='approve') THEN
  RAISE EXCEPTION 'Approved structure locked; raise a change request';
 ELSE
  IF action='propose' THEN
   IF v IS DISTINCT FROM coalesce(current_version,0)+1 OR jsonb_typeof(req->'proposal'->'epics') IS DISTINCT FROM 'array'
    OR jsonb_array_length(req->'proposal'->'epics')=0 THEN RAISE EXCEPTION 'Invalid proposal or revision'; END IF;
   INSERT INTO journey.structure_versions VALUES(p,i,v,req->'proposal',session_user);
  ELSIF current_version IS NULL OR v IS DISTINCT FROM current_version THEN RAISE EXCEPTION 'Stale revision';
  ELSIF action='delegate' THEN
   IF who<>'human' OR NOT EXISTS(SELECT 1 FROM journey.project_actors WHERE project_id=p AND login=target AND actor_type='agent')
    THEN RAISE EXCEPTION 'Human delegation to a project agent required'; END IF;
  ELSIF action='approve' THEN
   IF who<>'human' AND NOT (
    EXISTS(SELECT 1 FROM journey.structure_decisions WHERE project_id=p AND idea_id=i AND version=v AND step='delegate' AND delegate=session_user)
    AND EXISTS(SELECT 1 FROM journey.structure_checks WHERE project_id=p AND idea_id=i AND version=v AND verdict->>'mode'='autonomous'
     AND verdict->'errors'='[]' AND verdict->'flagged_pairs'='[]'))
    THEN RAISE EXCEPTION 'Human approval or validated delegation required'; END IF;
  ELSE RAISE EXCEPTION 'Unknown structure command';
  END IF;
  INSERT INTO journey.structure_decisions(project_id,idea_id,version,step,actor,delegate) VALUES(p,i,v,action,session_user,target);
 END IF;
 RETURN jsonb_build_object('project_id',p,'idea_id',i,'version',v,'step',action);
END $$;
REVOKE ALL ON FUNCTION journey.structure_command(jsonb) FROM PUBLIC;
COMMIT;
