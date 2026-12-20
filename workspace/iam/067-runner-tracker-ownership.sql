BEGIN;
-- Control-plane IAM bindings may check a specific package, never enumerate
-- Feature work or read another Feature's content through the ledger.
CREATE FUNCTION iam.runner_package_owned(feature uuid,destination bigint,wp bigint)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT EXISTS(
  SELECT FROM pm_workspace.tracker_package_owners o
  JOIN pm_live.grooming_features f ON f.feature_id=o.feature_id
  JOIN pm_live.grooming_packages m ON m.project_id=f.project_id AND m.wp_id=o.wp_id
  WHERE o.instance='local-openproject' AND o.feature_id=feature AND o.wp_id=wp
   AND f.project_id=destination
 )
$$;
REVOKE ALL ON FUNCTION iam.runner_package_owned(uuid,bigint,bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION iam.runner_package_owned(uuid,bigint,bigint) TO iam_provisioner;
-- The authenticated runner callback uses the same service pool as 038.
-- Restrict repository lookups to parents of visible Features.
DO $$ BEGIN
 IF EXISTS(SELECT FROM pg_roles WHERE rolname='autopm_p3_reviewer') THEN
  GRANT SELECT(project,repository_id) ON pm_workspace.project_repositories TO autopm_p3_reviewer;
  CREATE POLICY repository_service_feature_read ON pm_workspace.project_repositories
   FOR SELECT TO autopm_p3_reviewer USING(EXISTS(
    SELECT FROM pm_workspace.features f WHERE f.parent_project_id=project_repositories.project
   ));
 END IF;
END $$;
COMMIT;
