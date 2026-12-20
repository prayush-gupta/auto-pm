-- Apply to isolated fixtures only until migration/enforcement gates are approved.
BEGIN;
CREATE TABLE iam.tool_outbox(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 execution_id uuid NOT NULL REFERENCES iam.execution_authorizations(id),
 operation text NOT NULL,resource_id text NOT NULL,input jsonb NOT NULL,
 claims jsonb NOT NULL,credential_ref text NOT NULL,correlation_id text NOT NULL,
 status text NOT NULL DEFAULT 'queued' CHECK(status IN ('queued','dispatching','succeeded','denied','uncertain')),
 result jsonb,error_code text,created_at timestamptz NOT NULL DEFAULT now(),finished_at timestamptz);
CREATE INDEX tool_outbox_pending ON iam.tool_outbox(created_at) WHERE status='queued';
REVOKE ALL ON iam.tool_outbox FROM PUBLIC;
COMMIT;
