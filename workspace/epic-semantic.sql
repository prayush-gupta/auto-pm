BEGIN;
ALTER TABLE pm_planning.requirement_registry
  ADD COLUMN current_text text,
  ADD COLUMN content_revision bigint NOT NULL DEFAULT 1;
ALTER TABLE pm_planning.epic_structure ADD COLUMN needs_review boolean NOT NULL DEFAULT false;
ALTER TABLE pm_planning.story_plans ADD COLUMN needs_review boolean NOT NULL DEFAULT false;
ALTER TABLE pm_planning.epic_registry ADD COLUMN outcome text NOT NULL DEFAULT '';

CREATE TABLE pm_planning.requirement_checkpoints (
  project_id uuid NOT NULL REFERENCES pm_workspace.features(id),
  source_id text NOT NULL,
  section_id text NOT NULL,
  content_hash text NOT NULL,
  extracted jsonb NOT NULL CHECK (jsonb_typeof(extracted)='array'),
  PRIMARY KEY(project_id,source_id,section_id)
);
CREATE TABLE pm_planning.requirement_changes (
  project_id uuid NOT NULL,
  requirement_key text NOT NULL,
  content_revision bigint NOT NULL,
  classification text NOT NULL CHECK (classification IN ('CLARIFICATION','MODIFICATION')),
  before_text text NOT NULL,
  after_text text NOT NULL,
  evidence jsonb NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(project_id,requirement_key,content_revision),
  FOREIGN KEY(project_id,requirement_key) REFERENCES pm_planning.requirement_registry(project_id,requirement_key)
);
CREATE TABLE pm_planning.planning_embeddings (
  project_id uuid NOT NULL REFERENCES pm_workspace.features(id),
  model_identity text NOT NULL,
  content_hash text NOT NULL,
  embedding double precision[] NOT NULL CHECK (
    array_ndims(embedding)=1 AND array_lower(embedding,1)=1 AND cardinality(embedding)=768
    AND array_position(embedding,NULL) IS NULL
  ),
  PRIMARY KEY(project_id,model_identity,content_hash)
);
CREATE TABLE pm_planning.epic_decisions (
  project_id uuid NOT NULL REFERENCES pm_workspace.features(id),
  left_key text NOT NULL,
  right_key text NOT NULL,
  scope_hash text NOT NULL,
  decision text NOT NULL CHECK (decision IN ('ACCEPT','REJECT')),
  reason text NOT NULL CHECK (length(btrim(reason))>0),
  decided_at timestamptz NOT NULL DEFAULT now(),
  decided_by text,
  CHECK (left_key COLLATE "C" < right_key COLLATE "C"),
  PRIMARY KEY(project_id,left_key,right_key,scope_hash)
);
CREATE TABLE pm_planning.epic_structure_drafts (
  project_id uuid PRIMARY KEY REFERENCES pm_workspace.features(id),
  input_revision text NOT NULL,
  revision text NOT NULL,
  structure jsonb NOT NULL
);
CREATE TABLE pm_planning.epic_structure_owners (
  project_id uuid NOT NULL,
  requirement_key text NOT NULL,
  epic_key text NOT NULL,
  PRIMARY KEY(project_id,requirement_key),
  FOREIGN KEY(project_id) REFERENCES pm_planning.epic_structure(project_id) ON DELETE CASCADE,
  FOREIGN KEY(project_id,requirement_key) REFERENCES pm_planning.requirement_registry(project_id,requirement_key)
);
CREATE TABLE pm_planning.epic_structure_bindings (
  project_id uuid NOT NULL,
  candidate_key text NOT NULL,
  epic_id uuid NOT NULL,
  original_plan jsonb NOT NULL DEFAULT '{}',
  PRIMARY KEY(project_id,candidate_key),
  UNIQUE(project_id,epic_id),
  FOREIGN KEY(project_id,epic_id) REFERENCES pm_planning.epics(project_id,id)
);
CREATE TABLE pm_planning.epic_sync_snapshots (
  project_id uuid NOT NULL REFERENCES pm_workspace.features(id),
  revision text NOT NULL,
  tracker_project_id bigint NOT NULL,
  inventory jsonb NOT NULL CHECK (jsonb_typeof(inventory)='array'),
  recorded_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(project_id,revision)
);
GRANT SELECT,INSERT ON pm_planning.epic_sync_snapshots TO autopm_p3_reviewer;
GRANT SELECT,INSERT,UPDATE,DELETE ON pm_planning.requirement_checkpoints,pm_planning.epic_structure_drafts,
  pm_planning.epic_structure_owners TO autopm_p3_reviewer;
GRANT SELECT,INSERT,UPDATE ON pm_planning.requirement_changes,pm_planning.planning_embeddings,
  pm_planning.epic_decisions,pm_planning.epic_structure_bindings TO autopm_p3_reviewer;
COMMIT;
