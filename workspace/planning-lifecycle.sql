BEGIN;
ALTER TABLE pm_planning.stories ADD COLUMN adopted_snapshot jsonb;
CREATE TABLE pm_planning.mode_transitions (
  id uuid PRIMARY KEY REFERENCES pm_planning.operations(id),
  project_id uuid NOT NULL REFERENCES pm_workspace.features(id),
  from_mode text NOT NULL,
  to_mode text NOT NULL CHECK (to_mode IN ('legacy_backlog','incremental')),
  expected_epoch bigint NOT NULL,
  state text NOT NULL CHECK (state IN ('draining','committed','cancelled')),
  inventory_hash text NOT NULL,
  selection jsonb NOT NULL,
  requested_by text NOT NULL,
  requested_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz
);
CREATE UNIQUE INDEX mode_transition_open ON pm_planning.mode_transitions(project_id) WHERE state='draining';
CREATE TABLE pm_planning.adoption_exclusions (
  project_id uuid NOT NULL REFERENCES pm_workspace.features(id),
  tracker_project_id bigint NOT NULL,
  tracker_wp_id bigint NOT NULL,
  transition_id uuid NOT NULL REFERENCES pm_planning.mode_transitions(id),
  reason text NOT NULL,
  PRIMARY KEY (project_id,tracker_project_id,tracker_wp_id)
);
CREATE TABLE pm_planning.event_outbox (
  id uuid PRIMARY KEY,
  operation_id uuid NOT NULL REFERENCES pm_planning.operations(id),
  project_id uuid NOT NULL REFERENCES pm_workspace.features(id),
  topic text NOT NULL,
  event_key text NOT NULL UNIQUE,
  body jsonb NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','sending','sent','failed')),
  attempts integer NOT NULL DEFAULT 0,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  owner_token uuid,
  lease_until timestamptz,
  sent_at timestamptz
);
CREATE INDEX event_outbox_due ON pm_planning.event_outbox(status,next_attempt_at);
CREATE TABLE pm_planning.recon_runs (
  id uuid PRIMARY KEY REFERENCES pm_planning.operations(id),
  project_id uuid NOT NULL REFERENCES pm_workspace.features(id),
  source_manifest jsonb NOT NULL,
  config jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE pm_planning.recon_fact_cache (
  project_id uuid NOT NULL REFERENCES pm_workspace.features(id),
  cache_key text NOT NULL,
  facts jsonb NOT NULL,
  PRIMARY KEY (project_id,cache_key)
);
CREATE TABLE pm_planning.recon_findings (
  id uuid PRIMARY KEY,
  run_id uuid NOT NULL REFERENCES pm_planning.recon_runs(id),
  gap_hash text NOT NULL,
  evidence jsonb NOT NULL,
  UNIQUE (run_id,gap_hash)
);
CREATE TABLE pm_planning.recon_decisions (
  id uuid PRIMARY KEY REFERENCES pm_planning.operations(id),
  finding_id uuid NOT NULL UNIQUE REFERENCES pm_planning.recon_findings(id),
  decision text NOT NULL CHECK (decision IN ('fix','ignore','doc_is_wrong')),
  actor_id text NOT NULL,
  rationale text NOT NULL,
  decided_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE pm_planning.recon_ignored (
  project_id uuid NOT NULL REFERENCES pm_workspace.features(id),
  gap_hash text NOT NULL,
  decision_id uuid NOT NULL REFERENCES pm_planning.recon_decisions(id),
  PRIMARY KEY (project_id,gap_hash)
);
GRANT UPDATE ON pm_planning.project_modes TO autopm_p3_reviewer;
GRANT SELECT,INSERT,UPDATE ON pm_planning.mode_transitions,pm_planning.event_outbox TO autopm_p3_reviewer;
GRANT SELECT,INSERT ON pm_planning.adoption_exclusions,pm_planning.recon_runs,pm_planning.recon_fact_cache,
  pm_planning.recon_findings,pm_planning.recon_decisions,pm_planning.recon_ignored TO autopm_p3_reviewer;
COMMIT;
