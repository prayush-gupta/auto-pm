BEGIN;
-- Destination ownership belongs to the parent Project; package identity remains
-- Feature scoped. Do not make unrelated Projects share a destination.
ALTER TABLE pm_planning.project_modes
 DROP CONSTRAINT IF EXISTS project_modes_tracker_instance_tracker_project_id_key;

CREATE FUNCTION pm_workspace.assert_feature_tracker_binding() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE parent uuid; target bigint;
BEGIN
 IF NEW.tracker_project_id IS NULL THEN RETURN NEW; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('feature-tracker:'||coalesce(NEW.tracker_instance,'')||':'||NEW.tracker_project_id::text,0));
 SELECT f.parent_project_id,c.tracker_project_id INTO parent,target
 FROM pm_workspace.features f LEFT JOIN pm_workspace.projects c ON c.id=f.parent_project_id
 WHERE f.id=NEW.project_id;
 IF parent IS NOT NULL AND target IS DISTINCT FROM NEW.tracker_project_id THEN
  RAISE EXCEPTION 'Feature destination must match its parent Project';
 END IF;
 IF EXISTS(SELECT 1 FROM pm_planning.project_modes m JOIN pm_workspace.features f ON f.id=m.project_id
   WHERE m.project_id<>NEW.project_id AND m.tracker_project_id=NEW.tracker_project_id
   AND m.tracker_instance IS NOT DISTINCT FROM NEW.tracker_instance
   AND (parent IS NULL OR f.parent_project_id IS DISTINCT FROM parent)) THEN
  RAISE EXCEPTION 'OpenProject destination belongs to another Project';
 END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION pm_workspace.assert_feature_tracker_binding() FROM PUBLIC;
CREATE TRIGGER feature_tracker_binding BEFORE INSERT OR UPDATE OF tracker_project_id,tracker_instance ON pm_planning.project_modes
 FOR EACH ROW EXECUTE FUNCTION pm_workspace.assert_feature_tracker_binding();

-- A human can link an unclaimed package in the parent destination. Refuse to
-- claim packages already present in delivery history, including sibling rows
-- that are deliberately invisible to the caller's Feature scope.
CREATE FUNCTION pm_workspace.assert_feature_package_claim() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 IF EXISTS(SELECT 1 FROM pm_planning.stories WHERE tracker_wp_id=NEW.wp_id AND project_id<>NEW.project)
  OR EXISTS(SELECT 1 FROM pm_planning.epics WHERE tracker_wp_id=NEW.wp_id AND project_id<>NEW.project)
  OR EXISTS(SELECT 1 FROM pm_proposal.receipts p JOIN pm_proposal.runs r ON r.id=p.run
    WHERE p.tracker_id=NEW.wp_id AND p.state='confirmed' AND r.project<>NEW.project)
  OR EXISTS(SELECT 1 FROM pm_workspace.features f CROSS JOIN LATERAL
    jsonb_each(CASE WHEN jsonb_typeof(f.content->'items')='object' THEN f.content->'items' ELSE '{}'::jsonb END) i
    WHERE f.id<>NEW.project AND i.value->>'id'=NEW.wp_id::text)
 THEN RAISE EXCEPTION 'Work package already belongs to another Feature' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION pm_workspace.assert_feature_package_claim() FROM PUBLIC;
CREATE TRIGGER feature_package_claim BEFORE INSERT ON pm_workspace.package_links
 FOR EACH ROW EXECUTE FUNCTION pm_workspace.assert_feature_package_claim();
COMMIT;
