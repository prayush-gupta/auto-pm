BEGIN;
CREATE TABLE iam.installation_setup (
 id boolean PRIMARY KEY DEFAULT true CHECK (id),
 scope_id uuid NOT NULL DEFAULT gen_random_uuid(),
 first_owner_id uuid NOT NULL REFERENCES pm_workspace.users(identity_id),
 workspace_id uuid NOT NULL REFERENCES iam.workspaces(id),
 revision integer NOT NULL DEFAULT 0,
 onboarding text NOT NULL DEFAULT 'needed' CHECK (onboarding IN ('needed','skipped','finished')),
 selections jsonb,
 models jsonb NOT NULL DEFAULT '[]',
 reported_hardware jsonb,
 installed_models jsonb NOT NULL DEFAULT '[]',
 service_status jsonb NOT NULL DEFAULT '{}'
);
CREATE TABLE iam.installation_setup_jobs (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 revision integer NOT NULL,
 status text NOT NULL DEFAULT 'queued'
  CHECK (status IN ('queued','running','succeeded','failed','cancelled','needs_reconciliation')),
 steps jsonb NOT NULL,
 cancelled boolean NOT NULL DEFAULT false,
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX installation_setup_one_active_job ON iam.installation_setup_jobs ((true))
 WHERE status IN ('queued','running');
CREATE TABLE iam.installation_setup_requests (
 actor_id uuid NOT NULL REFERENCES pm_workspace.users(identity_id),
 request_key text NOT NULL,
 fingerprint text NOT NULL,
 job_id uuid REFERENCES iam.installation_setup_jobs(id),
 PRIMARY KEY(actor_id,request_key)
);
REVOKE ALL ON iam.installation_setup FROM PUBLIC;
REVOKE ALL ON iam.installation_setup_jobs, iam.installation_setup_requests FROM PUBLIC;
GRANT SELECT, INSERT ON iam.installation_setup, iam.installation_setup_requests TO iam_provisioner;
GRANT UPDATE (revision,onboarding,selections,models,reported_hardware,installed_models,service_status)
 ON iam.installation_setup TO iam_provisioner;
GRANT SELECT, INSERT, UPDATE ON iam.installation_setup_jobs TO iam_provisioner;
-- The existing local settings service needs its singleton configuration even
-- before there is an IAM session. This policy does not cover Project rows.
CREATE POLICY installation_settings_reader ON pm_workspace.app_config
 FOR SELECT TO autopm_p3_reviewer USING (id=1);
GRANT SELECT(id,settings), UPDATE(settings) ON pm_workspace.app_config TO iam_provisioner;
CREATE POLICY installation_settings_control ON pm_workspace.app_config
 TO iam_provisioner USING (id=1) WITH CHECK (id=1);
COMMIT;
