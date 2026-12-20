-- Phase 3 planning schema for disposable integration. A3 governs live deployment.
BEGIN;
SELECT pg_advisory_xact_lock(hashtext('autopm.model-broker.migration'));
ALTER TABLE pm_planning.operations
  ADD CONSTRAINT operations_project_identity UNIQUE (project_id,id);

CREATE TABLE pm_planning.epics (
  id uuid PRIMARY KEY,
  project_id uuid NOT NULL REFERENCES pm_workspace.features(id),
  epic_no bigint NOT NULL CHECK (epic_no > 0),
  epic_key text NOT NULL,
  next_story_no bigint NOT NULL DEFAULT 1 CHECK (next_story_no > 0),
  state text NOT NULL CHECK (state IN ('draft','active')),
  origin text NOT NULL CHECK (origin IN ('legacy','incremental','tracker')),
  tracker_wp_id bigint CHECK (tracker_wp_id > 0),
  tracker_project_id bigint CHECK (tracker_project_id > 0),
  story_type_id bigint CHECK (story_type_id > 0),
  tracker_lock_version bigint CHECK (tracker_lock_version >= 0),
  dev_plan_page_id text,
  dev_plan_url text,
  dev_plan_hash text CHECK (dev_plan_hash ~ '^[0-9a-f]{64}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (project_id,id), UNIQUE (project_id,epic_no),
  UNIQUE (project_id,epic_key), UNIQUE (project_id,tracker_wp_id),
  CHECK (state <> 'active' OR (tracker_wp_id IS NOT NULL AND tracker_project_id IS NOT NULL AND story_type_id IS NOT NULL))
);

CREATE TABLE pm_planning.stories (
  id uuid PRIMARY KEY,
  project_id uuid NOT NULL,
  epic_id uuid NOT NULL,
  number bigint NOT NULL CHECK (number > 0),
  story_key text NOT NULL,
  state text NOT NULL CHECK (state IN ('pending','blocked','creating','created','cancelled','superseded')),
  origin text NOT NULL CHECK (origin IN ('legacy','incremental','tracker')),
  tracker_wp_id bigint CHECK (tracker_wp_id > 0),
  tracker_lock_version bigint CHECK (tracker_lock_version >= 0),
  first_created_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (project_id,epic_id) REFERENCES pm_planning.epics(project_id,id),
  UNIQUE (project_id,epic_id,id), UNIQUE (epic_id,number),
  UNIQUE (project_id,story_key), UNIQUE (project_id,tracker_wp_id),
  CHECK (state <> 'created' OR (tracker_wp_id IS NOT NULL AND first_created_at IS NOT NULL))
);

CREATE TABLE pm_planning.story_plans (
  id uuid PRIMARY KEY,
  project_id uuid NOT NULL,
  epic_id uuid NOT NULL,
  version bigint NOT NULL CHECK (version > 0),
  status text NOT NULL CHECK (status IN ('draft','in_review','approved','superseded')),
  source_manifest jsonb NOT NULL CHECK (jsonb_typeof(source_manifest)='array'),
  source_hash text NOT NULL CHECK (source_hash ~ '^[0-9a-f]{64}$'),
  feedback text,
  base_plan_id uuid,
  operation_id uuid NOT NULL UNIQUE,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (project_id,epic_id) REFERENCES pm_planning.epics(project_id,id),
  FOREIGN KEY (project_id,operation_id) REFERENCES pm_planning.operations(project_id,id),
  FOREIGN KEY (project_id,epic_id,base_plan_id) REFERENCES pm_planning.story_plans(project_id,epic_id,id),
  UNIQUE (project_id,epic_id,id), UNIQUE (epic_id,version)
);
CREATE UNIQUE INDEX story_plans_current ON pm_planning.story_plans(epic_id) WHERE status <> 'superseded';

CREATE TABLE pm_planning.story_plan_items (
  plan_id uuid NOT NULL,
  story_id uuid NOT NULL,
  project_id uuid NOT NULL,
  epic_id uuid NOT NULL,
  seq bigint NOT NULL CHECK (seq > 0),
  proposed_title text NOT NULL,
  proposed_statement text NOT NULL,
  readiness text NOT NULL CHECK (readiness IN ('ready','blocked')),
  missing_info text,
  source_doc_ids jsonb NOT NULL CHECK (jsonb_typeof(source_doc_ids)='array'),
  item_hash text NOT NULL CHECK (item_hash ~ '^[0-9a-f]{64}$'),
  locked boolean NOT NULL,
  state_at_version text NOT NULL CHECK (state_at_version IN ('pending','blocked','creating','created','cancelled','superseded')),
  FOREIGN KEY (project_id,epic_id,plan_id) REFERENCES pm_planning.story_plans(project_id,epic_id,id),
  FOREIGN KEY (project_id,epic_id,story_id) REFERENCES pm_planning.stories(project_id,epic_id,id),
  PRIMARY KEY (plan_id,story_id), UNIQUE (plan_id,seq), UNIQUE (project_id,plan_id,story_id),
  CHECK ((readiness='blocked') = (missing_info IS NOT NULL))
);
CREATE INDEX story_plan_items_story ON pm_planning.story_plan_items(story_id,plan_id);

CREATE TABLE pm_planning.story_plan_dependencies (
  plan_id uuid NOT NULL,
  story_id uuid NOT NULL,
  depends_on_story_id uuid NOT NULL,
  PRIMARY KEY (plan_id,story_id,depends_on_story_id),
  FOREIGN KEY (plan_id,story_id) REFERENCES pm_planning.story_plan_items(plan_id,story_id),
  FOREIGN KEY (plan_id,depends_on_story_id) REFERENCES pm_planning.story_plan_items(plan_id,story_id),
  CHECK (story_id <> depends_on_story_id)
);

CREATE TABLE pm_planning.story_approvals (
  id uuid PRIMARY KEY,
  project_id uuid NOT NULL,
  plan_id uuid NOT NULL,
  story_id uuid NOT NULL,
  approved_by text NOT NULL,
  approved_at timestamptz NOT NULL DEFAULT now(),
  recorded_at timestamptz NOT NULL DEFAULT now(),
  source text NOT NULL CHECK (source IN ('ui','carried_forward')),
  carried_from_approval_id uuid,
  dependency_override boolean NOT NULL,
  missing_dependency_keys jsonb NOT NULL CHECK (jsonb_typeof(missing_dependency_keys)='array'),
  blocked_override boolean NOT NULL,
  override_reason text,
  approved_item_hash text NOT NULL CHECK (approved_item_hash ~ '^[0-9a-f]{64}$'),
  operation_id uuid NOT NULL,
  FOREIGN KEY (project_id,plan_id,story_id) REFERENCES pm_planning.story_plan_items(project_id,plan_id,story_id),
  FOREIGN KEY (project_id,operation_id) REFERENCES pm_planning.operations(project_id,id),
  FOREIGN KEY (story_id,carried_from_approval_id) REFERENCES pm_planning.story_approvals(story_id,id),
  UNIQUE (plan_id,story_id), UNIQUE (story_id,id),
  CHECK ((source='carried_forward') = (carried_from_approval_id IS NOT NULL)),
  CHECK (dependency_override = (jsonb_array_length(missing_dependency_keys)>0)),
  CHECK ((dependency_override OR blocked_override) = (override_reason IS NOT NULL))
);

CREATE TABLE pm_planning.write_intents (
  id uuid PRIMARY KEY,
  operation_id uuid NOT NULL,
  project_id uuid NOT NULL,
  epic_id uuid NOT NULL,
  story_id uuid NOT NULL,
  target text NOT NULL CHECK (target='tracker_story'),
  action text NOT NULL CHECK (action='create'),
  resource_key text NOT NULL UNIQUE,
  marker text NOT NULL CHECK (length(btrim(marker))>0),
  payload jsonb NOT NULL CHECK (jsonb_typeof(payload)='object'),
  payload_hash text NOT NULL CHECK (payload_hash ~ '^[0-9a-f]{64}$'),
  state text NOT NULL CHECK (state IN ('reserved','sending','uncertain','confirmed','retryable','failed','abandoned')),
  attempt integer NOT NULL DEFAULT 0 CHECK (attempt >= 0),
  owner_token uuid,
  lease_until timestamptz,
  next_attempt_at timestamptz,
  external_id text,
  response_meta jsonb CHECK (jsonb_typeof(response_meta)='object'),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (project_id,operation_id) REFERENCES pm_planning.operations(project_id,id),
  FOREIGN KEY (project_id,epic_id,story_id) REFERENCES pm_planning.stories(project_id,epic_id,id),
  UNIQUE (story_id,target,action),
  CHECK (state <> 'sending' OR (owner_token IS NOT NULL AND lease_until IS NOT NULL AND attempt > 0)),
  CHECK (state <> 'confirmed' OR (external_id IS NOT NULL AND response_meta IS NOT NULL))
);
CREATE INDEX write_intents_due ON pm_planning.write_intents(state,next_attempt_at);

CREATE TABLE pm_planning.audit_log (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  ts timestamptz NOT NULL DEFAULT now(),
  project_id uuid NOT NULL REFERENCES pm_workspace.features(id),
  operation_id uuid NOT NULL,
  actor_kind text NOT NULL CHECK (actor_kind IN ('user','system')),
  actor_id text NOT NULL,
  action text NOT NULL,
  entity_type text NOT NULL,
  entity_id text NOT NULL,
  before jsonb,
  after jsonb,
  reason text,
  FOREIGN KEY (project_id,operation_id) REFERENCES pm_planning.operations(project_id,id)
);
CREATE INDEX audit_log_project_time ON pm_planning.audit_log(project_id,ts);
CREATE INDEX audit_log_operation ON pm_planning.audit_log(operation_id);

GRANT SELECT,INSERT,UPDATE ON pm_planning.epics,pm_planning.stories,pm_planning.story_plans,
  pm_planning.write_intents TO autopm_p3_reviewer;
GRANT SELECT,INSERT ON pm_planning.story_plan_items,pm_planning.story_plan_dependencies,
  pm_planning.story_approvals,pm_planning.audit_log TO autopm_p3_reviewer;
COMMIT;
