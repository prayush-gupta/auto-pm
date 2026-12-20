BEGIN;
CREATE TABLE pm_planning.diagram_registry (
  diagram_id uuid PRIMARY KEY,
  project_id uuid NOT NULL REFERENCES pm_workspace.features(id),
  document_key text NOT NULL,
  outline_doc_id uuid,
  section_key text NOT NULL,
  section_heading text NOT NULL,
  diagram_type text NOT NULL CHECK (diagram_type IN ('flowchart','sequenceDiagram','stateDiagram-v2','erDiagram')),
  source_hash text NOT NULL,
  source_snapshot_ref text NOT NULL,
  published_mermaid_hash text,
  published_revision text,
  status text NOT NULL CHECK (status IN ('proposed','approved','published','stale','conflict','orphaned','locked','failed')),
  ownership text NOT NULL DEFAULT 'agent' CHECK (ownership IN ('agent','human')),
  operation_id uuid NOT NULL REFERENCES pm_planning.operations(id),
  validator_version text NOT NULL,
  last_checked_at timestamptz NOT NULL DEFAULT now(),
  last_refreshed_at timestamptz
);
CREATE INDEX diagram_registry_document ON pm_planning.diagram_registry(project_id,document_key);
CREATE TABLE pm_planning.diagram_revisions (
  diagram_id uuid NOT NULL REFERENCES pm_planning.diagram_registry(diagram_id),
  revision_hash text NOT NULL,
  operation_id uuid NOT NULL REFERENCES pm_planning.operations(id),
  source_snapshot_ref text NOT NULL,
  proposal jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (diagram_id,revision_hash)
);
CREATE TABLE pm_planning.diagram_passes (
  project_id uuid NOT NULL REFERENCES pm_workspace.features(id),
  document_key text NOT NULL,
  revision_hash text NOT NULL,
  operation_id uuid NOT NULL REFERENCES pm_planning.operations(id),
  result jsonb NOT NULL,
  PRIMARY KEY (project_id,document_key,revision_hash)
);
GRANT SELECT,INSERT,UPDATE ON pm_planning.diagram_registry TO autopm_p3_reviewer;
GRANT SELECT,INSERT ON pm_planning.diagram_revisions,pm_planning.diagram_passes TO autopm_p3_reviewer;
COMMIT;
