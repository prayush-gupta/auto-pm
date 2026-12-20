-- Platform records have no destination or binding authority. Non-null binding
-- project IDs and the existing composite FK exclude them from every Feature.
BEGIN;
ALTER TABLE iam.integration_connections ALTER COLUMN project_id DROP NOT NULL;
ALTER TABLE iam.integration_connections ADD CONSTRAINT integration_platform_scope
 CHECK ((project_id IS NULL) = (config @> '{"platform":true}'::jsonb));
COMMIT;
