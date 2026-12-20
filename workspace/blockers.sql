BEGIN;
SELECT pg_advisory_xact_lock(hashtext('autopm.blockers.v1'));
CREATE TABLE IF NOT EXISTS pm_planning.blocker_batches (
 id uuid PRIMARY KEY, project_id uuid NOT NULL REFERENCES pm_workspace.features(id),
 request_key text NOT NULL, input jsonb NOT NULL, operation_id uuid NOT NULL REFERENCES pm_planning.operations(id),
 state text NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','processed','failed')), result jsonb, error text,
 created_at timestamptz NOT NULL DEFAULT now(), UNIQUE(project_id,request_key)
);
CREATE TABLE IF NOT EXISTS pm_planning.blocker_questions (
 id uuid PRIMARY KEY, project_id uuid NOT NULL REFERENCES pm_workspace.features(id), scope jsonb NOT NULL,
 question text NOT NULL, reason text NOT NULL, requirement text NOT NULL,
 state text NOT NULL DEFAULT 'open' CHECK(state IN ('open','partial','confirmed','published','superseded','dismissed')),
 revision integer NOT NULL DEFAULT 1, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS pm_planning.blocker_answers (
 id uuid PRIMARY KEY, question_id uuid NOT NULL REFERENCES pm_planning.blocker_questions(id), version integer NOT NULL,
 content jsonb NOT NULL, source text NOT NULL CHECK(source IN ('manual','ai-assisted','documentation')),
 state text NOT NULL DEFAULT 'proposed' CHECK(state IN ('proposed','approved','rejected','superseded')),
 actor text NOT NULL, complete boolean NOT NULL DEFAULT false,
 created_at timestamptz NOT NULL DEFAULT now(), UNIQUE(question_id,version)
);
CREATE TABLE IF NOT EXISTS pm_planning.blocker_approvals (
 id uuid PRIMARY KEY, answer_id uuid NOT NULL REFERENCES pm_planning.blocker_answers(id), actor text NOT NULL,
 action text NOT NULL, reason text NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS pm_planning.blocker_publications (
 answer_id uuid PRIMARY KEY REFERENCES pm_planning.blocker_answers(id), operation_id uuid NOT NULL REFERENCES pm_planning.operations(id),
 state text NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','published')), document_id uuid, receipt jsonb
);
CREATE TABLE IF NOT EXISTS pm_planning.blocker_documents (
 project_id uuid PRIMARY KEY REFERENCES pm_workspace.features(id), document_id uuid NOT NULL UNIQUE, collection_id uuid NOT NULL
);
CREATE TABLE IF NOT EXISTS pm_planning.blocker_story_state (
 project_id uuid NOT NULL REFERENCES pm_workspace.features(id), story_id bigint NOT NULL, tracker_project_id bigint NOT NULL,
 fingerprint text NOT NULL, generation integer NOT NULL DEFAULT 1, other_blocks jsonb NOT NULL DEFAULT '[]',
 blocked_status text NOT NULL, release_receipt jsonb, failure text, PRIMARY KEY(project_id,story_id)
);
CREATE TABLE IF NOT EXISTS pm_planning.blocker_story_links (
 project_id uuid NOT NULL, story_id bigint NOT NULL, question_id uuid NOT NULL REFERENCES pm_planning.blocker_questions(id),
 state text NOT NULL DEFAULT 'active' CHECK(state IN ('active','satisfied','dismissed')),
 answer_id uuid REFERENCES pm_planning.blocker_answers(id), evidence jsonb, dismissal_reason text,
 PRIMARY KEY(project_id,story_id,question_id), FOREIGN KEY(project_id,story_id) REFERENCES pm_planning.blocker_story_state(project_id,story_id)
);
CREATE TABLE IF NOT EXISTS pm_planning.blocker_origins (
 batch_id uuid NOT NULL REFERENCES pm_planning.blocker_batches(id), position integer NOT NULL,
 question_id uuid NOT NULL REFERENCES pm_planning.blocker_questions(id), original jsonb NOT NULL, classification jsonb NOT NULL,
 PRIMARY KEY(batch_id,position)
);
CREATE OR REPLACE FUNCTION pm_planning.blocker_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_TABLE_NAME='blocker_answers' THEN
  IF (NEW.id,NEW.question_id,NEW.version,NEW.content,NEW.source,NEW.actor,NEW.complete) IS DISTINCT FROM
     (OLD.id,OLD.question_id,OLD.version,OLD.content,OLD.source,OLD.actor,OLD.complete) THEN RAISE EXCEPTION 'Immutable answer version'; END IF;
  IF NEW.state<>OLD.state AND NOT ((OLD.state='proposed' AND NEW.state IN ('approved','rejected','superseded')) OR (OLD.state='approved' AND NEW.state='superseded')) THEN RAISE EXCEPTION 'Invalid proposal transition'; END IF;
 ELSE
  IF NEW.id<>OLD.id OR NEW.project_id<>OLD.project_id OR NEW.scope<>OLD.scope THEN RAISE EXCEPTION 'Immutable question identity and scope'; END IF;
  IF NEW.state<>OLD.state AND NOT (
   (OLD.state IN ('open','partial') AND NEW.state IN ('open','partial','confirmed','dismissed','superseded')) OR
   (OLD.state='confirmed' AND NEW.state IN ('published','open','partial','superseded')) OR
   (OLD.state IN ('published','dismissed','superseded') AND NEW.state IN ('open','superseded'))
  ) THEN RAISE EXCEPTION 'Invalid question transition'; END IF;
 END IF;
 RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS blocker_question_guard ON pm_planning.blocker_questions;
CREATE TRIGGER blocker_question_guard BEFORE UPDATE ON pm_planning.blocker_questions FOR EACH ROW EXECUTE FUNCTION pm_planning.blocker_guard();
DROP TRIGGER IF EXISTS blocker_answer_guard ON pm_planning.blocker_answers;
CREATE TRIGGER blocker_answer_guard BEFORE UPDATE ON pm_planning.blocker_answers FOR EACH ROW EXECUTE FUNCTION pm_planning.blocker_guard();
CREATE INDEX IF NOT EXISTS blocker_questions_project ON pm_planning.blocker_questions(project_id,state);
GRANT SELECT,INSERT,UPDATE ON pm_planning.blocker_batches,pm_planning.blocker_questions,pm_planning.blocker_answers,
 pm_planning.blocker_publications,pm_planning.blocker_documents,pm_planning.blocker_story_state,pm_planning.blocker_story_links TO autopm_p3_reviewer;
GRANT SELECT,INSERT ON pm_planning.blocker_approvals,pm_planning.blocker_origins TO autopm_p3_reviewer;
CREATE OR REPLACE FUNCTION pm_planning.blocker_link_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM pm_planning.blocker_questions q WHERE q.id=NEW.question_id AND q.project_id=NEW.project_id) THEN RAISE EXCEPTION 'Question dependency crosses project'; END IF;
 IF NEW.state='dismissed' AND coalesce(length(btrim(NEW.dismissal_reason)),0)=0 THEN RAISE EXCEPTION 'Dependency dismissal needs justification'; END IF;
 IF NEW.state='satisfied' THEN
  IF NEW.answer_id IS NULL AND (NEW.evidence IS NULL OR jsonb_typeof(NEW.evidence)<>'array' OR jsonb_array_length(NEW.evidence)=0) THEN RAISE EXCEPTION 'Satisfied dependency needs authoritative evidence'; END IF;
  IF NEW.answer_id IS NOT NULL AND NOT EXISTS(
   SELECT 1 FROM pm_planning.blocker_answers a JOIN pm_planning.blocker_questions replacement ON replacement.id=a.question_id
   JOIN pm_planning.blocker_questions original ON original.id=NEW.question_id
   JOIN pm_planning.blocker_publications bp ON bp.answer_id=a.id AND bp.state='published'
   WHERE a.id=NEW.answer_id AND a.state='approved' AND a.complete AND replacement.project_id=NEW.project_id
    AND replacement.scope=original.scope AND replacement.state='published'
  ) THEN RAISE EXCEPTION 'Applicable verified answer required'; END IF;
 END IF;
 RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS blocker_story_link_guard ON pm_planning.blocker_story_links;
CREATE TRIGGER blocker_story_link_guard BEFORE INSERT OR UPDATE ON pm_planning.blocker_story_links FOR EACH ROW EXECUTE FUNCTION pm_planning.blocker_link_guard();
CREATE OR REPLACE FUNCTION pm_planning.blocker_sources_changed() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE operation uuid; digest text; identity text;
BEGIN
 IF NOT EXISTS(SELECT 1 FROM pm_planning.blocker_story_state WHERE project_id=NEW.id AND release_receipt IS NOT NULL) THEN RETURN NEW; END IF;
 digest:=encode(sha256(convert_to(jsonb_build_array(NEW.content->'review',NEW.content->'pages',NEW.content->'planningRecords',NEW.content->'openProject')::text,'UTF8')),'hex');
 identity:='blockers:source-change:'||NEW.id||':'||digest;
 INSERT INTO pm_planning.operations(id,project_id,kind,idempotency_key,request_hash,status,max_attempts)
 VALUES(gen_random_uuid(),NEW.id,'blocker_evidence_changed',identity,digest,'queued',8) ON CONFLICT DO NOTHING RETURNING id INTO operation;
 IF operation IS NOT NULL THEN
  INSERT INTO pm_planning.event_outbox(id,operation_id,project_id,topic,event_key,body)
  VALUES(gen_random_uuid(),operation,NEW.id,'blocker_evidence_changed',identity,jsonb_build_object('project_id',NEW.id)) ON CONFLICT DO NOTHING;
 END IF;
 RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS blocker_sources_changed ON pm_workspace.features;
CREATE TRIGGER blocker_sources_changed AFTER UPDATE OF content ON pm_workspace.features FOR EACH ROW
 WHEN (OLD.content->'review' IS DISTINCT FROM NEW.content->'review' OR OLD.content->'pages' IS DISTINCT FROM NEW.content->'pages'
 OR OLD.content->'planningRecords' IS DISTINCT FROM NEW.content->'planningRecords' OR OLD.content->'openProject' IS DISTINCT FROM NEW.content->'openProject')
 EXECUTE FUNCTION pm_planning.blocker_sources_changed();
-- Answer application creates immutable story revisions before any tracker write.
CREATE TABLE IF NOT EXISTS pm_planning.story_answer_revisions (
 id uuid PRIMARY KEY, project_id uuid NOT NULL REFERENCES pm_workspace.features(id), story_id bigint NOT NULL,
 revision integer NOT NULL CHECK(revision>0), parent_id uuid REFERENCES pm_planning.story_answer_revisions(id),
 input_hash text NOT NULL, base_hash text NOT NULL, requirements_fingerprint text NOT NULL, evidence_hash text NOT NULL,
 answers jsonb NOT NULL, sources jsonb NOT NULL, input jsonb NOT NULL, result jsonb NOT NULL,
 operation_id uuid NOT NULL REFERENCES pm_planning.operations(id), created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(project_id,story_id,revision), UNIQUE(project_id,story_id,input_hash), UNIQUE(project_id,story_id,id)
);
CREATE TABLE IF NOT EXISTS pm_planning.story_answer_heads (
 project_id uuid NOT NULL, story_id bigint NOT NULL, revision_id uuid NOT NULL,
 PRIMARY KEY(project_id,story_id), FOREIGN KEY(project_id,story_id,revision_id) REFERENCES pm_planning.story_answer_revisions(project_id,story_id,id)
);
CREATE TABLE IF NOT EXISTS pm_planning.story_answer_publications (
 revision_id uuid PRIMARY KEY REFERENCES pm_planning.story_answer_revisions(id), receipt jsonb NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE OR REPLACE FUNCTION pm_planning.immutable_answer_revision() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'Immutable story answer revision or publication'; END $$;
DROP TRIGGER IF EXISTS immutable_answer_revision ON pm_planning.story_answer_revisions;
CREATE TRIGGER immutable_answer_revision BEFORE UPDATE OR DELETE ON pm_planning.story_answer_revisions FOR EACH ROW EXECUTE FUNCTION pm_planning.immutable_answer_revision();
DROP TRIGGER IF EXISTS immutable_answer_publication ON pm_planning.story_answer_publications;
CREATE TRIGGER immutable_answer_publication BEFORE UPDATE OR DELETE ON pm_planning.story_answer_publications FOR EACH ROW EXECUTE FUNCTION pm_planning.immutable_answer_revision();
GRANT SELECT,INSERT ON pm_planning.story_answer_revisions,pm_planning.story_answer_publications TO autopm_p3_reviewer;
GRANT SELECT,INSERT,UPDATE ON pm_planning.story_answer_heads TO autopm_p3_reviewer;
COMMIT;
