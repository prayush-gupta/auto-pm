BEGIN;
-- The service broker resolves credentials only after verifying operation/project
-- scope. It is not a browser/Runner identity and has no credential write grants.
CREATE POLICY broker_key_read ON pm_workspace.project_api_keys FOR SELECT TO autopm_model_broker USING(true);
CREATE POLICY broker_project_read ON pm_workspace.features FOR SELECT TO autopm_model_broker USING(true);
COMMIT;
