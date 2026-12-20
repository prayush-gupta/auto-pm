BEGIN;
-- Scanner credentials may see eligible package coordinates only. Keep the
-- Feature join private and require current membership as well as reservation.
CREATE SCHEMA IF NOT EXISTS pm_live;
CREATE OR REPLACE VIEW pm_live.grooming_features AS
 SELECT f.id AS feature_id, m.tracker_project_id::integer AS project_id
 FROM pm_workspace.features f JOIN pm_planning.project_modes m ON m.project_id=f.id
 LEFT JOIN pm_workspace.projects p ON p.id=f.parent_project_id AND p.workspace_id=f.workspace_id
 WHERE NOT m.draining AND m.tracker_project_id IS NOT NULL
 AND coalesce(m.tracker_instance,'local-openproject')='local-openproject'
 AND f.state<>'archived' AND f.content->'archived' IS DISTINCT FROM 'true'::jsonb
 AND (f.parent_project_id IS NULL OR (p.archived_at IS NULL AND p.id IS NOT NULL
  AND pm_workspace.effective_tracker(f.binding_mode,f.tracker_override_id,p.tracker_project_id)=m.tracker_project_id))
 AND coalesce(f.content#>>'{openProject,id}',f.content#>>'{settings,openProjectId}')=m.tracker_project_id::text;
REVOKE ALL ON pm_live.grooming_features FROM PUBLIC;

CREATE OR REPLACE VIEW pm_live.grooming_destinations AS
 SELECT DISTINCT project_id FROM pm_live.grooming_features;
CREATE OR REPLACE VIEW pm_live.grooming_packages WITH (security_barrier=true) AS
 SELECT g.project_id,o.wp_id
 FROM pm_live.grooming_features g
 JOIN pm_workspace.tracker_package_owners o ON o.feature_id=g.feature_id AND o.instance='local-openproject'
 WHERE EXISTS (SELECT FROM pm_workspace.package_links WHERE project=g.feature_id AND wp_id=o.wp_id)
 OR EXISTS (SELECT FROM pm_planning.epics WHERE project_id=g.feature_id AND tracker_wp_id=o.wp_id)
 OR EXISTS (SELECT FROM pm_planning.stories WHERE project_id=g.feature_id AND tracker_wp_id=o.wp_id)
 OR EXISTS (SELECT FROM pm_proposal.receipts r JOIN pm_proposal.runs u ON u.id=r.run
   WHERE u.project=g.feature_id AND r.state='confirmed' AND r.tracker_id=o.wp_id)
 OR EXISTS (SELECT FROM pm_workspace.features f CROSS JOIN LATERAL jsonb_each(
  CASE WHEN jsonb_typeof(f.content->'items')='object' THEN f.content->'items' ELSE '{}'::jsonb END) i
   WHERE f.id=g.feature_id AND i.value->>'id'=o.wp_id::text);
REVOKE ALL ON pm_live.grooming_destinations,pm_live.grooming_packages FROM PUBLIC;
DO $$
DECLARE audience text;
BEGIN
 FOR audience IN SELECT rolname FROM pg_roles WHERE rolname IN ('autopm_p3_agent','autopm_p3_reviewer') LOOP
  EXECUTE format('GRANT SELECT ON pm_live.grooming_destinations,pm_live.grooming_packages TO %I',audience);
 END LOOP;
END $$;
COMMIT;
