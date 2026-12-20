BEGIN;
CREATE TABLE iam.token_renewals(
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,execution_id uuid NOT NULL REFERENCES iam.execution_authorizations(id),
 audience text NOT NULL CHECK(audience IN ('auto-pm:n8n','auto-pm:tool-gateway','auto-pm:callback')),
 at timestamptz NOT NULL DEFAULT now(),succeeded boolean NOT NULL DEFAULT false);
CREATE INDEX token_renewals_window ON iam.token_renewals(execution_id,audience,at);
REVOKE ALL ON iam.token_renewals FROM PUBLIC;
COMMIT;
