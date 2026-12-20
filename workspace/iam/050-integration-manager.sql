BEGIN;

CREATE TABLE iam.integration_connections (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 project_id uuid NOT NULL REFERENCES pm_workspace.projects(id),
 provider_id text NOT NULL,
 label text NOT NULL,
 base_url text NOT NULL,
 config jsonb NOT NULL DEFAULT '{}',
 sealed text,
 status text NOT NULL DEFAULT 'configured' CHECK (status IN ('configured','verified','error','disabled')),
 check_result jsonb,
 revision integer NOT NULL DEFAULT 1,
 UNIQUE(project_id,id)
);
CREATE TABLE iam.integration_bindings (
 project_id uuid NOT NULL,
 connection_id uuid NOT NULL,
 feature_id uuid NOT NULL REFERENCES pm_workspace.features(id),
 resources jsonb NOT NULL,
 PRIMARY KEY(project_id,connection_id,feature_id),
 FOREIGN KEY(project_id,connection_id) REFERENCES iam.integration_connections(project_id,id)
);
CREATE TABLE iam.integration_operations (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 project_id uuid NOT NULL,
 connection_id uuid NOT NULL,
 feature_id uuid NOT NULL,
 request_key text NOT NULL CHECK (length(request_key) BETWEEN 1 AND 200),
 fingerprint text NOT NULL,
 state text NOT NULL DEFAULT 'reserved' CHECK(state IN ('reserved','pending','uncertain','failed','succeeded','unsupported')),
 receipt jsonb,
 UNIQUE(project_id,connection_id,feature_id,request_key),
 FOREIGN KEY(project_id,connection_id,feature_id) REFERENCES iam.integration_bindings(project_id,connection_id,feature_id)
);
CREATE TABLE iam.integration_work (
 project_id uuid NOT NULL,
 connection_id uuid NOT NULL,
 feature_id uuid NOT NULL,
 external_id text NOT NULL,
 PRIMARY KEY(project_id,connection_id,external_id),
 FOREIGN KEY(project_id,connection_id,feature_id) REFERENCES iam.integration_bindings(project_id,connection_id,feature_id)
);

CREATE FUNCTION iam.enforce_integration_binding() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
 IF NOT EXISTS (
  SELECT 1 FROM pm_workspace.features f JOIN pm_workspace.projects p ON p.id=f.parent_project_id AND p.workspace_id=f.workspace_id
  WHERE f.id=NEW.feature_id AND p.id=NEW.project_id AND p.archived_at IS NULL AND f.content->'archived' IS DISTINCT FROM 'true'::jsonb
 ) THEN
  RAISE EXCEPTION 'Integration binding requires exact active Feature membership' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION iam.enforce_integration_binding() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION iam.enforce_integration_binding() TO iam_provisioner;
CREATE TRIGGER integration_binding_scope BEFORE INSERT OR UPDATE ON iam.integration_bindings
 FOR EACH ROW EXECUTE FUNCTION iam.enforce_integration_binding();

-- This data is reached through the existing control service, never by browser or
-- worker SQL. In particular, ciphertext is not granted to the content runtime.
DO $$
DECLARE item text;
BEGIN
 FOREACH item IN ARRAY ARRAY['integration_connections','integration_bindings','integration_operations','integration_work']
 LOOP
  EXECUTE format('ALTER TABLE iam.%I ENABLE ROW LEVEL SECURITY',item);
  EXECUTE format('ALTER TABLE iam.%I FORCE ROW LEVEL SECURITY',item);
  EXECUTE format('CREATE POLICY integration_control ON iam.%I TO iam_provisioner USING (true) WITH CHECK (true)',item);
  EXECUTE format('REVOKE ALL ON iam.%I FROM PUBLIC',item);
  EXECUTE format('GRANT SELECT, INSERT, UPDATE ON iam.%I TO iam_provisioner',item);
 END LOOP;
END $$;
COMMIT;
