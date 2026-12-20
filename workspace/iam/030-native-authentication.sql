BEGIN;
-- Keep account IDs, assignments and history; no provider password is imported.
ALTER TABLE iam.sessions ADD COLUMN IF NOT EXISTS authentication_method text NOT NULL DEFAULT 'oidc'
 CHECK(authentication_method IN ('oidc','local'));
ALTER TABLE iam.sessions ADD CONSTRAINT local_session_identity CHECK
 (authentication_method<>'local' OR (issuer='urn:autopm:local' AND subject=user_id::text AND NOT mfa));
-- Only the control runtime can authenticate passwords. Content/worker roles
-- still cannot read hashes, and continue to enforce project RLS.
GRANT SELECT(salt,hash) ON pm_workspace.users TO iam_provisioner;
DO $$ DECLARE signature text; definition text; original text; BEGIN
 FOREACH signature IN ARRAY ARRAY['iam.project_access(uuid,uuid,boolean)','iam.create_interface_project(uuid,jsonb)'] LOOP
  definition:=pg_get_functiondef(signature::regprocedure);original:=definition;
  definition:=replace(definition,
   's.verified_at>statement_timestamp()-interval ''60 seconds''',
   '(s.authentication_method=''local'' OR s.verified_at>statement_timestamp()-interval ''60 seconds'')');
  IF definition=original THEN RAISE EXCEPTION 'Unexpected authorization function: %',signature; END IF;
  EXECUTE definition;
 END LOOP;
END $$;
COMMIT;
