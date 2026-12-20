-- Additive migration. Apply as database owner; no existing execution authority changes.
BEGIN;
CREATE SCHEMA IF NOT EXISTS pm_live;
REVOKE ALL ON SCHEMA pm_live FROM PUBLIC;
CREATE TABLE IF NOT EXISTS pm_live.events (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 event_uid text NOT NULL UNIQUE CHECK(length(event_uid) BETWEEN 1 AND 200),
 schema_version integer NOT NULL DEFAULT 1 CHECK(schema_version=1),
 project_id uuid NOT NULL REFERENCES pm_workspace.features(id),
 activity_id text NOT NULL, source text NOT NULL, type text NOT NULL,
 occurred_at timestamptz NOT NULL, received_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 epic_id text, story_id text, execution_id text, run_id text, agent_id text,
 invocation_id text, output_id text, chunk_index integer,
 functional jsonb NOT NULL,
 UNIQUE(output_id,chunk_index)
);
CREATE INDEX IF NOT EXISTS live_events_project_cursor ON pm_live.events(project_id,id);
CREATE INDEX IF NOT EXISTS live_events_activity ON pm_live.events(project_id,activity_id,id);
CREATE INDEX IF NOT EXISTS live_events_hierarchy ON pm_live.events(project_id,epic_id,story_id,id);
CREATE TABLE IF NOT EXISTS pm_live.activities (
 project_id uuid NOT NULL REFERENCES pm_workspace.features(id), activity_id text NOT NULL,
 revision bigint NOT NULL, title text NOT NULL, status text NOT NULL,
 epic_id text, story_id text, agent_id text, started_at timestamptz NOT NULL,
 updated_at timestamptz NOT NULL, ended_at timestamptz, summary text NOT NULL DEFAULT '',
 preview text NOT NULL DEFAULT '', content_kind text NOT NULL DEFAULT 'text',
 PRIMARY KEY(project_id,activity_id)
);
CREATE INDEX IF NOT EXISTS live_activity_history ON pm_live.activities(project_id,revision DESC);
CREATE TABLE IF NOT EXISTS pm_live.actions (
 project_id uuid NOT NULL REFERENCES pm_workspace.features(id), id text NOT NULL,
 activity_id text NOT NULL, revision bigint NOT NULL, kind text NOT NULL,
 question text NOT NULL, status text NOT NULL DEFAULT 'open',
 artifact_id text, artifact_version integer, context text NOT NULL DEFAULT '',
 response text, updated_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(project_id,id)
);
CREATE TABLE IF NOT EXISTS pm_live.commands (
 project_id uuid NOT NULL REFERENCES pm_workspace.features(id), id text NOT NULL,
 action_id text NOT NULL, expected_revision bigint NOT NULL, actor text NOT NULL,
 kind text NOT NULL, payload jsonb NOT NULL, status text NOT NULL DEFAULT 'submitted',
 created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(project_id,id)
);
CREATE TABLE IF NOT EXISTS pm_live.artifacts (
 project_id uuid NOT NULL REFERENCES pm_workspace.features(id), id text NOT NULL, version integer NOT NULL,
 parent_version integer, content_hash text NOT NULL, content text NOT NULL, content_kind text NOT NULL,
 activity_id text NOT NULL, run_id text, invocation_id text, author text NOT NULL,
 publication_state text NOT NULL DEFAULT 'draft', created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(project_id,id,version)
);
CREATE TABLE IF NOT EXISTS pm_live.outbox (
 id text PRIMARY KEY, project_id uuid NOT NULL REFERENCES pm_workspace.features(id),
 envelope jsonb NOT NULL, attempts integer NOT NULL DEFAULT 0,
 available_at timestamptz NOT NULL DEFAULT now(), created_at timestamptz NOT NULL DEFAULT now(),
 delivered_at timestamptz
);
GRANT USAGE ON SCHEMA pm_live TO autopm_p3_reviewer,autopm_p3_agent;
GRANT SELECT,INSERT,UPDATE,DELETE ON ALL TABLES IN SCHEMA pm_live TO autopm_p3_reviewer,autopm_p3_agent;
GRANT USAGE,SELECT ON ALL SEQUENCES IN SCHEMA pm_live TO autopm_p3_reviewer,autopm_p3_agent;
COMMIT;
