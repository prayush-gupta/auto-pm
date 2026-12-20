BEGIN;
CREATE SCHEMA IF NOT EXISTS pm_proposal;
CREATE TABLE IF NOT EXISTS pm_proposal.prompts(key text NOT NULL,version integer NOT NULL,text text NOT NULL,actor text NOT NULL,created_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(key,version));
CREATE TABLE IF NOT EXISTS pm_proposal.runs(id uuid PRIMARY KEY,project uuid NOT NULL REFERENCES pm_workspace.features(id),stage text NOT NULL,parent uuid REFERENCES pm_proposal.runs(id),snapshot jsonb NOT NULL,state text NOT NULL DEFAULT 'draft',output jsonb,revision text,approval jsonb,progress jsonb NOT NULL DEFAULT '{}',created_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS pm_proposal.batches(key text PRIMARY KEY,output jsonb NOT NULL,created_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS pm_proposal.receipts(local_id uuid PRIMARY KEY,run uuid NOT NULL REFERENCES pm_proposal.runs(id),tracker_id bigint,baseline jsonb,state text NOT NULL,detail jsonb);
ALTER TABLE pm_proposal.runs ADD COLUMN IF NOT EXISTS owner_token uuid;
ALTER TABLE pm_proposal.runs ADD COLUMN IF NOT EXISTS generation bigint NOT NULL DEFAULT 0;
ALTER TABLE pm_proposal.runs ADD COLUMN IF NOT EXISTS lease_until timestamptz;
ALTER TABLE pm_proposal.runs ADD COLUMN IF NOT EXISTS heartbeat_at timestamptz;
ALTER TABLE pm_proposal.runs ADD COLUMN IF NOT EXISTS logical_key text;
CREATE UNIQUE INDEX IF NOT EXISTS proposal_logical_identity ON pm_proposal.runs(project,stage,logical_key)
 WHERE logical_key IS NOT NULL AND NOT(snapshot ? 'foundationReset');
CREATE TABLE IF NOT EXISTS pm_proposal.request_keys(
 project uuid NOT NULL REFERENCES pm_workspace.features(id),request_key uuid NOT NULL,payload_hash text NOT NULL,
 run_id uuid NOT NULL REFERENCES pm_proposal.runs(id),PRIMARY KEY(project,request_key));
CREATE UNIQUE INDEX IF NOT EXISTS proposal_parent_identity ON pm_proposal.runs(project,stage,parent,(snapshot->>'parentRevision'))
 WHERE parent IS NOT NULL AND stage='consolidation' AND NOT(snapshot ? 'foundationReset');
CREATE UNIQUE INDEX IF NOT EXISTS proposal_bootstrap_identity ON pm_proposal.runs(project,(snapshot->>'bootstrapPlanId'),(coalesce(snapshot->>'feedbackKey','')))
 WHERE stage='epics' AND snapshot ? 'bootstrapPlanId' AND NOT(snapshot ? 'foundationReset');
ALTER TABLE pm_workspace.lifecycle_operations ADD COLUMN IF NOT EXISTS owner_token uuid;
ALTER TABLE pm_workspace.lifecycle_operations ADD COLUMN IF NOT EXISTS generation bigint NOT NULL DEFAULT 0;
ALTER TABLE pm_workspace.lifecycle_operations ADD COLUMN IF NOT EXISTS lease_until timestamptz;
ALTER TABLE pm_workspace.lifecycle_operations ADD COLUMN IF NOT EXISTS heartbeat_at timestamptz;
CREATE UNIQUE INDEX IF NOT EXISTS proposal_execution_active ON pm_workspace.lifecycle_operations(project,(input->>'planningRunId'))
 WHERE kind='planning-execute' AND state IN ('queued','running');
CREATE TABLE IF NOT EXISTS pm_proposal.revisions(
 id uuid PRIMARY KEY,run_id uuid NOT NULL REFERENCES pm_proposal.runs(id),digest text NOT NULL,
 output jsonb NOT NULL,snapshot jsonb NOT NULL,created_at timestamptz NOT NULL DEFAULT clock_timestamp(),UNIQUE(run_id,digest));
CREATE OR REPLACE FUNCTION pm_proposal.immutable_revision() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'Planning revisions are immutable'; END; $$;
DROP TRIGGER IF EXISTS immutable_revision ON pm_proposal.revisions;
CREATE TRIGGER immutable_revision BEFORE UPDATE OR DELETE ON pm_proposal.revisions FOR EACH ROW EXECUTE FUNCTION pm_proposal.immutable_revision();
CREATE TABLE IF NOT EXISTS pm_proposal.write_intents(
 resource_id uuid PRIMARY KEY,run_id uuid NOT NULL REFERENCES pm_proposal.runs(id),
 payload_hash text NOT NULL,state text NOT NULL CHECK(state IN ('pending','sent','resolved','conflict')),
 owner_token uuid NOT NULL,external_id bigint,detail jsonb,updated_at timestamptz NOT NULL DEFAULT clock_timestamp());
ALTER TABLE pm_proposal.write_intents ADD COLUMN IF NOT EXISTS payload jsonb;
DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='autopm_p3_reviewer') THEN
  GRANT USAGE ON SCHEMA pm_proposal TO autopm_p3_reviewer;
  GRANT SELECT,INSERT,UPDATE ON ALL TABLES IN SCHEMA pm_proposal TO autopm_p3_reviewer;
 END IF;
END $$;
COMMIT;
