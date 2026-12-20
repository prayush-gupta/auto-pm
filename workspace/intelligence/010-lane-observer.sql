BEGIN;
-- Resource scheduling observes lane state only; it gains no call/prompt data.
GRANT SELECT ON pm_planning.model_lanes TO iam_provisioner;
CREATE POLICY rag_lane_observer ON pm_planning.model_lanes FOR SELECT TO iam_provisioner USING(true);
COMMIT;
