-- Additive Auto-RAG schema; requires IAM migrations 001-023. Apply with ON_ERROR_STOP.
BEGIN;
CREATE SCHEMA IF NOT EXISTS rag;
REVOKE ALL ON SCHEMA rag FROM PUBLIC;
GRANT USAGE ON SCHEMA rag TO iam_application,iam_worker,iam_provisioner;
CREATE TABLE rag.feature_grants(user_id uuid NOT NULL REFERENCES pm_workspace.users(identity_id),feature text NOT NULL CHECK(feature IN ('enterprise_search','index_admin')),enabled boolean NOT NULL DEFAULT true,PRIMARY KEY(user_id,feature));
ALTER TABLE rag.feature_grants ENABLE ROW LEVEL SECURITY;
ALTER TABLE rag.feature_grants FORCE ROW LEVEL SECURITY;
CREATE POLICY feature_control ON rag.feature_grants TO iam_provisioner USING(true) WITH CHECK(true);
GRANT SELECT,INSERT,UPDATE ON rag.feature_grants TO iam_provisioner;
CREATE TABLE rag.sources(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), collection_id uuid NOT NULL REFERENCES iam.knowledge_collections(id),
 kind text NOT NULL CHECK(kind IN ('autopm','openproject','outline','git','files','database','runner','n8n','infrastructure','testing','decisions')),
 external_id text NOT NULL, binding text NOT NULL, state text NOT NULL DEFAULT 'quarantined' CHECK(state IN ('active','quarantined','archived')),
 allowed_users uuid[] NOT NULL DEFAULT '{}', interval_seconds integer NOT NULL DEFAULT 10800 CHECK(interval_seconds BETWEEN 60 AND 604800),
 cursor jsonb NOT NULL DEFAULT '{}', last_success timestamptz, next_sync timestamptz NOT NULL DEFAULT now(),
 last_error text, updated_at timestamptz NOT NULL DEFAULT now(),exclusions text[] NOT NULL DEFAULT '{}', UNIQUE(collection_id,kind,external_id));
CREATE FUNCTION rag.source_access(source uuid,writing boolean) RETURNS boolean LANGUAGE sql STABLE AS $$
 SELECT EXISTS(SELECT 1 FROM rag.sources s WHERE s.id=source AND s.state='active'
 AND (NOT writing OR current_setting('iam.operation',true) IN ('project.configure','documents.edit'))
 AND iam.knowledge_access(s.collection_id,writing)
 AND (cardinality(s.allowed_users)=0 OR nullif(current_setting('iam.actor_id',true),'')::uuid=ANY(s.allowed_users)))
$$;
REVOKE ALL ON FUNCTION rag.source_access(uuid,boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION rag.source_access(uuid,boolean) TO iam_application,iam_worker;
CREATE TABLE rag.records(
 source_id uuid NOT NULL REFERENCES rag.sources(id), id text NOT NULL, version text NOT NULL,
 title text NOT NULL, url text NOT NULL DEFAULT '', content_type text NOT NULL, lifecycle_stage text NOT NULL DEFAULT '',
 content_hash text NOT NULL, updated_at timestamptz NOT NULL, indexed_at timestamptz NOT NULL DEFAULT now(),
 is_current boolean NOT NULL DEFAULT true, published boolean NOT NULL DEFAULT true, deleted boolean NOT NULL DEFAULT false,
 allowed_users uuid[] NOT NULL DEFAULT '{}', metadata jsonb NOT NULL DEFAULT '{}',
 PRIMARY KEY(source_id,id,version));
CREATE UNIQUE INDEX rag_current_record ON rag.records(source_id,id) WHERE is_current;
CREATE TABLE rag.chunks(
 source_id uuid NOT NULL, record_id text NOT NULL, version text NOT NULL, id text NOT NULL,
 content text NOT NULL, embedding jsonb, model_identity text NOT NULL DEFAULT '',
 search tsvector GENERATED ALWAYS AS (to_tsvector('simple',content)) STORED,
 PRIMARY KEY(source_id,record_id,version,id), FOREIGN KEY(source_id,record_id,version) REFERENCES rag.records(source_id,id,version) ON DELETE CASCADE);
CREATE INDEX rag_chunk_keywords ON rag.chunks USING gin(search);
CREATE TABLE rag.jobs(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),source_id uuid NOT NULL REFERENCES rag.sources(id),
 actor_id uuid NOT NULL,session_id uuid,project_id uuid NOT NULL,workspace_id uuid NOT NULL,authority jsonb,
 state text NOT NULL DEFAULT 'queued' CHECK(state IN ('queued','running','retry','done','dead','cancelled')),
 attempts integer NOT NULL DEFAULT 0, lease uuid,lease_until timestamptz,available_at timestamptz NOT NULL DEFAULT now(),
 created_at timestamptz NOT NULL DEFAULT now(),finished_at timestamptz,last_error text,progress jsonb NOT NULL DEFAULT '{}',rebuild boolean NOT NULL DEFAULT false);
CREATE UNIQUE INDEX rag_one_source_job ON rag.jobs(source_id) WHERE state IN ('queued','running','retry');
CREATE TABLE rag.job_records(job_id uuid NOT NULL REFERENCES rag.jobs(id),source_id uuid NOT NULL,id text NOT NULL,version text NOT NULL,PRIMARY KEY(job_id,source_id,id),FOREIGN KEY(source_id,id,version) REFERENCES rag.records(source_id,id,version));
ALTER TABLE rag.job_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE rag.job_records FORCE ROW LEVEL SECURITY;
CREATE POLICY job_record_owner ON rag.job_records TO iam_application,iam_worker USING(EXISTS(SELECT 1 FROM rag.jobs j WHERE j.id=job_records.job_id)) WITH CHECK(EXISTS(SELECT 1 FROM rag.jobs j WHERE j.id=job_records.job_id));
GRANT SELECT,INSERT,UPDATE ON rag.job_records TO iam_application,iam_worker;
CREATE TABLE rag.conversations(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),actor_id uuid NOT NULL,created_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE rag.turns(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),conversation_id uuid NOT NULL REFERENCES rag.conversations(id),
 question text NOT NULL,answer text NOT NULL,evidence jsonb NOT NULL,created_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE rag.events(id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,source_id uuid NOT NULL REFERENCES rag.sources(id),
 kind text NOT NULL,created_at timestamptz NOT NULL DEFAULT now());
-- Source policy does not call source_access, avoiding recursive RLS evaluation.
ALTER TABLE rag.sources ENABLE ROW LEVEL SECURITY;
ALTER TABLE rag.sources FORCE ROW LEVEL SECURITY;
CREATE POLICY source_read ON rag.sources FOR SELECT TO iam_application,iam_worker USING(iam.knowledge_access(collection_id,false) AND (cardinality(allowed_users)=0 OR nullif(current_setting('iam.actor_id',true),'')::uuid=ANY(allowed_users)));
CREATE POLICY source_insert ON rag.sources FOR INSERT TO iam_application,iam_worker WITH CHECK(current_setting('iam.operation',true)='project.configure' AND iam.knowledge_access(collection_id,true));
CREATE POLICY source_update ON rag.sources FOR UPDATE TO iam_application,iam_worker USING(current_setting('iam.operation',true)='project.configure' AND iam.knowledge_access(collection_id,true)) WITH CHECK(current_setting('iam.operation',true)='project.configure' AND iam.knowledge_access(collection_id,true));
CREATE POLICY source_control ON rag.sources TO iam_provisioner USING(true) WITH CHECK(true);
ALTER TABLE rag.records ENABLE ROW LEVEL SECURITY;
ALTER TABLE rag.records FORCE ROW LEVEL SECURITY;
CREATE POLICY record_read ON rag.records FOR SELECT TO iam_application,iam_worker USING((published OR current_setting('iam.operation',true)='project.configure') AND rag.source_access(source_id,false) AND (cardinality(allowed_users)=0 OR nullif(current_setting('iam.actor_id',true),'')::uuid=ANY(allowed_users)));
CREATE POLICY record_insert ON rag.records FOR INSERT TO iam_application,iam_worker WITH CHECK(rag.source_access(source_id,true));
CREATE POLICY record_update ON rag.records FOR UPDATE TO iam_application,iam_worker USING(rag.source_access(source_id,true)) WITH CHECK(rag.source_access(source_id,true));
ALTER TABLE rag.chunks ENABLE ROW LEVEL SECURITY;
ALTER TABLE rag.chunks FORCE ROW LEVEL SECURITY;
CREATE POLICY chunk_read ON rag.chunks FOR SELECT TO iam_application,iam_worker USING(EXISTS(SELECT 1 FROM rag.records r WHERE r.source_id=chunks.source_id AND r.id=chunks.record_id AND r.version=chunks.version));
CREATE POLICY chunk_insert ON rag.chunks FOR INSERT TO iam_application,iam_worker WITH CHECK(rag.source_access(source_id,true));
CREATE POLICY chunk_update ON rag.chunks FOR UPDATE TO iam_application,iam_worker USING(rag.source_access(source_id,true)) WITH CHECK(rag.source_access(source_id,true));
ALTER TABLE rag.jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE rag.jobs FORCE ROW LEVEL SECURITY;
CREATE POLICY job_scope ON rag.jobs TO iam_application,iam_worker USING(rag.source_access(source_id,true) AND actor_id::text=current_setting('iam.actor_id',true)) WITH CHECK(rag.source_access(source_id,true) AND actor_id::text=current_setting('iam.actor_id',true));
CREATE POLICY job_control ON rag.jobs TO iam_provisioner USING(true) WITH CHECK(true);
CREATE POLICY job_manager_read ON rag.jobs FOR SELECT TO iam_application,iam_worker USING(current_setting('iam.operation',true)='project.configure' AND rag.source_access(source_id,true));
CREATE POLICY job_manager_retry ON rag.jobs FOR UPDATE TO iam_application,iam_worker USING(current_setting('iam.operation',true)='project.configure' AND rag.source_access(source_id,true)) WITH CHECK(current_setting('iam.operation',true)='project.configure' AND rag.source_access(source_id,true));
ALTER TABLE rag.conversations ENABLE ROW LEVEL SECURITY;
ALTER TABLE rag.conversations FORCE ROW LEVEL SECURITY;
CREATE POLICY conversation_owner ON rag.conversations TO iam_application,iam_worker USING(actor_id::text=current_setting('iam.actor_id',true)) WITH CHECK(actor_id::text=current_setting('iam.actor_id',true));
ALTER TABLE rag.turns ENABLE ROW LEVEL SECURITY;
ALTER TABLE rag.turns FORCE ROW LEVEL SECURITY;
CREATE POLICY turn_owner ON rag.turns TO iam_application,iam_worker USING(EXISTS(SELECT 1 FROM rag.conversations c WHERE c.id=turns.conversation_id)) WITH CHECK(EXISTS(SELECT 1 FROM rag.conversations c WHERE c.id=turns.conversation_id));
ALTER TABLE rag.events ENABLE ROW LEVEL SECURITY;
ALTER TABLE rag.events FORCE ROW LEVEL SECURITY;
CREATE POLICY event_read ON rag.events FOR SELECT TO iam_application,iam_worker USING(rag.source_access(source_id,false));
CREATE POLICY event_write ON rag.events FOR INSERT TO iam_application,iam_worker WITH CHECK(rag.source_access(source_id,true));
GRANT SELECT,INSERT,UPDATE ON rag.sources,rag.records,rag.chunks,rag.jobs,rag.conversations,rag.turns TO iam_application,iam_worker;
GRANT SELECT,INSERT ON rag.events TO iam_application,iam_worker;
GRANT USAGE ON SEQUENCE rag.events_id_seq TO iam_application,iam_worker;
GRANT SELECT,INSERT,UPDATE ON rag.sources,rag.jobs TO iam_provisioner;
COMMIT;
