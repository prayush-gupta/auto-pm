-- Isolated migration only. Production application and migration gates are separate.
BEGIN;
CREATE SCHEMA IF NOT EXISTS iam;
REVOKE ALL ON SCHEMA iam FROM PUBLIC;
ALTER TABLE pm_workspace.users ADD COLUMN IF NOT EXISTS identity_id uuid DEFAULT gen_random_uuid();
ALTER TABLE pm_workspace.users ALTER COLUMN identity_id SET NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS users_identity_id ON pm_workspace.users(identity_id);
ALTER TABLE pm_workspace.users ADD COLUMN IF NOT EXISTS lifecycle text NOT NULL DEFAULT 'invited'
 CHECK (lifecycle IN ('invited','active','suspended','deactivated','anonymised'));
-- Legacy enabled does NOT establish verified active IAM membership.
ALTER TABLE pm_workspace.users ADD COLUMN IF NOT EXISTS authorization_version bigint NOT NULL DEFAULT 1;
ALTER TABLE pm_workspace.users ADD COLUMN IF NOT EXISTS protected_recovery boolean NOT NULL DEFAULT false;
CREATE TABLE IF NOT EXISTS iam.workspaces(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),name text NOT NULL);
ALTER TABLE pm_workspace.features ADD COLUMN IF NOT EXISTS workspace_id uuid REFERENCES iam.workspaces(id);
CREATE TABLE IF NOT EXISTS iam.provider_links(
 user_id uuid NOT NULL REFERENCES pm_workspace.users(identity_id),issuer text NOT NULL,subject text NOT NULL,
 enabled boolean NOT NULL DEFAULT false,mfa_enrolled boolean NOT NULL DEFAULT false,
 normal_login_verified_at timestamptz,verified_at timestamptz,
 PRIMARY KEY(issuer,subject),UNIQUE(user_id,issuer));
CREATE TABLE IF NOT EXISTS iam.sessions(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),user_id uuid NOT NULL REFERENCES pm_workspace.users(identity_id),
 issuer text NOT NULL,subject text NOT NULL,provider_session_ref text NOT NULL,
 cookie_hash text NOT NULL UNIQUE,expires_at timestamptz NOT NULL,authenticated_at timestamptz NOT NULL,
 verified_at timestamptz NOT NULL,mfa boolean NOT NULL DEFAULT false,revoked_at timestamptz,
 FOREIGN KEY(issuer,subject) REFERENCES iam.provider_links(issuer,subject));
CREATE TABLE IF NOT EXISTS iam.role_assignments(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),user_id uuid NOT NULL REFERENCES pm_workspace.users(identity_id),
 role text NOT NULL CHECK(role IN ('administrator','project_manager','contributor','approver','viewer','auditor')),
 scope text NOT NULL CHECK(scope IN ('platform','workspace','project')),
 workspace_id uuid REFERENCES iam.workspaces(id),project_id uuid REFERENCES pm_workspace.features(id),
 granted_by uuid REFERENCES pm_workspace.users(identity_id),revoked_at timestamptz,
 CHECK ((scope='platform' AND workspace_id IS NULL AND project_id IS NULL AND role IN ('administrator','auditor')) OR
        (scope='workspace' AND workspace_id IS NOT NULL AND project_id IS NULL AND role IN ('project_manager','viewer','auditor')) OR
        (scope='project' AND workspace_id IS NOT NULL AND project_id IS NOT NULL AND role<>'administrator')));
CREATE TABLE IF NOT EXISTS iam.capability_grants(
 assignment_id uuid NOT NULL REFERENCES iam.role_assignments(id),
 capability text NOT NULL CHECK(capability IN ('requirements.generate','execution.functional.start','artifacts.publish',
 'development.execute','qa.execute','approval.decide','audit.project.export','workflows.manage')),
 granted_by uuid NOT NULL REFERENCES pm_workspace.users(identity_id),revoked_at timestamptz,
 PRIMARY KEY(assignment_id,capability));
CREATE TABLE IF NOT EXISTS iam.revocations(
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,user_id uuid REFERENCES pm_workspace.users(identity_id),
 execution_id uuid,token_id text,key_id text,reason text NOT NULL,created_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS iam.execution_authorizations(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),user_id uuid NOT NULL REFERENCES pm_workspace.users(identity_id),
 service_id uuid NOT NULL REFERENCES pm_workspace.users(identity_id),workspace_id uuid NOT NULL REFERENCES iam.workspaces(id),
 project_id uuid NOT NULL REFERENCES pm_workspace.features(id),authorization_version bigint NOT NULL,
 actions jsonb NOT NULL,resources jsonb NOT NULL,agent_actions jsonb NOT NULL,project_actions jsonb NOT NULL,
 integration_actions jsonb NOT NULL,expires_at timestamptz NOT NULL,revoked_at timestamptz);
CREATE TABLE IF NOT EXISTS iam.callback_receipts(
 execution_id uuid NOT NULL REFERENCES iam.execution_authorizations(id),nonce text NOT NULL,
 request_hash text NOT NULL,result jsonb NOT NULL,created_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(execution_id,nonce));
CREATE TABLE IF NOT EXISTS iam.audit_events(
 sequence bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,at timestamptz NOT NULL DEFAULT now(),
 actor_id uuid,service_id uuid,workspace_id uuid,project_id uuid,operation text NOT NULL,
 resource text,decision text NOT NULL,correlation_id text NOT NULL,payload jsonb NOT NULL,
 previous_hash text NOT NULL,event_hash text NOT NULL UNIQUE);
CREATE TABLE IF NOT EXISTS iam.managed_accounts(
 system text NOT NULL,external_id text NOT NULL,user_id uuid NOT NULL REFERENCES pm_workspace.users(identity_id),
 managed boolean NOT NULL DEFAULT false,protected boolean NOT NULL DEFAULT false,origin text NOT NULL,
 desired jsonb NOT NULL,observed jsonb,last_verified_at timestamptz,status text NOT NULL DEFAULT 'unverified',
 PRIMARY KEY(system,external_id));
CREATE TABLE IF NOT EXISTS iam.provisioning_jobs(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),system text NOT NULL,external_id text NOT NULL,
 desired jsonb NOT NULL,status text NOT NULL DEFAULT 'pending',attempts integer NOT NULL DEFAULT 0,
 next_attempt_at timestamptz NOT NULL DEFAULT now(),error_code text,
 FOREIGN KEY(system,external_id) REFERENCES iam.managed_accounts(system,external_id));
-- No runtime grants yet: keep new tables inaccessible until policy/role review.
REVOKE ALL ON ALL TABLES IN SCHEMA iam FROM PUBLIC;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA iam FROM PUBLIC;
COMMIT;
