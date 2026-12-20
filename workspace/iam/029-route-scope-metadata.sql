BEGIN;
-- Control can resolve a saved Planning run's project and a retried decision's
-- action type, without reading proposal bodies or command response payloads.
GRANT USAGE ON SCHEMA pm_proposal,pm_live TO iam_provisioner;
GRANT SELECT(id,project) ON pm_proposal.runs TO iam_provisioner;
GRANT SELECT(project_id,id,kind) ON pm_live.commands TO iam_provisioner;
CREATE POLICY iam_route_scope_metadata ON pm_proposal.runs FOR SELECT TO iam_provisioner USING(true);
CREATE POLICY iam_route_scope_metadata ON pm_live.commands FOR SELECT TO iam_provisioner USING(true);
COMMIT;
