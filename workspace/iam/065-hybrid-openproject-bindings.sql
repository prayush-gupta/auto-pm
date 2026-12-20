BEGIN;
-- Run the preflight block separately first. Repeat under lock to prevent drift.
LOCK TABLE pm_workspace.projects,pm_workspace.features,pm_planning.project_modes,
 pm_workspace.package_links,pm_planning.stories,pm_planning.epics,pm_proposal.runs,
 pm_proposal.receipts IN SHARE ROW EXCLUSIVE MODE;
-- BEGIN PREFLIGHT
DO $$
DECLARE problems jsonb;
BEGIN
 WITH legacy AS (
  SELECT f.id,f.parent_project_id,coalesce(f.parent_project_id,f.id) AS owner_id,
   p.tracker_project_id AS parent,m.tracker_instance,m.tracker_project_id AS mode_id,
   nullif(f.content#>>'{openProject,id}','') AS linked,
   nullif(f.content#>>'{settings,openProjectId}','') AS hint
  FROM pm_workspace.features f LEFT JOIN pm_workspace.projects p ON p.id=f.parent_project_id
  LEFT JOIN pm_planning.project_modes m ON m.project_id=f.id
 ), targets AS (
  SELECT id AS owner_id,tracker_project_id::text AS destination FROM pm_workspace.projects
  UNION SELECT owner_id,coalesce(mode_id::text,linked,hint) FROM legacy
  UNION SELECT l.owner_id,t.tracker_project_id::text FROM legacy l JOIN iam.tracker_project_links t ON t.project_id=l.id WHERE t.tracker_instance='local-openproject'
 ), claims AS (
  SELECT project AS feature_id,wp_id FROM pm_workspace.package_links
  UNION SELECT project_id,tracker_wp_id FROM pm_planning.stories
  UNION SELECT project_id,tracker_wp_id FROM pm_planning.epics
  UNION SELECT r.project,p.tracker_id FROM pm_proposal.receipts p JOIN pm_proposal.runs r ON r.id=p.run
  UNION SELECT f.id,(i.value->>'id')::bigint FROM pm_workspace.features f CROSS JOIN LATERAL
   jsonb_each(CASE WHEN jsonb_typeof(f.content->'items')='object' THEN f.content->'items' ELSE '{}'::jsonb END) i
   WHERE i.value->>'id' ~ '^[0-9]{1,15}$'
 ), issues AS (
  SELECT 'inconsistent destination' AS problem,to_jsonb(l) AS detail FROM legacy l
   WHERE tracker_instance<>'local-openproject'
    OR EXISTS(SELECT FROM unnest(ARRAY[mode_id::text,linked,hint]) AS t(value)
      WHERE value IS NOT NULL AND (value !~ '^[1-9][0-9]{0,15}$'
       OR value IS DISTINCT FROM coalesce(mode_id::text,linked,hint)
       OR (parent_project_id IS NOT NULL AND value IS DISTINCT FROM parent::text)))
  UNION ALL SELECT 'IAM tracker link mismatch',to_jsonb(t) FROM iam.tracker_project_links t JOIN legacy l ON t.project_id=l.id
   WHERE l.parent_project_id IS NOT NULL AND (t.tracker_instance<>'local-openproject' OR t.tracker_project_id IS DISTINCT FROM l.parent)
  UNION ALL SELECT 'destination shared by different Projects',jsonb_build_object('id',destination,'owners',array_agg(owner_id))
   FROM targets WHERE destination IS NOT NULL GROUP BY destination HAVING count(*)>1
  UNION ALL SELECT 'duplicate package owner',jsonb_build_object('wp',wp_id,'features',array_agg(feature_id))
   FROM claims WHERE wp_id IS NOT NULL GROUP BY wp_id HAVING count(*)>1
  UNION ALL SELECT 'published without destination',jsonb_build_object('feature',id,'wp',wp_id)
   FROM legacy JOIN claims ON feature_id=id WHERE parent_project_id IS NOT NULL AND parent IS NULL AND wp_id IS NOT NULL
  UNION ALL SELECT 'epic destination mismatch',jsonb_build_object('feature',l.id,'epic',e.id)
   FROM legacy l JOIN pm_planning.epics e ON e.project_id=l.id WHERE l.parent_project_id IS NOT NULL
    AND e.tracker_project_id IS NOT NULL AND e.tracker_project_id IS DISTINCT FROM l.parent
 )
 SELECT jsonb_agg(issues) INTO problems FROM issues;
 IF problems IS NOT NULL THEN RAISE EXCEPTION 'Resolve legacy tracker conflicts before migration' USING DETAIL=problems::text; END IF;
END $$;
-- END PREFLIGHT

ALTER TABLE pm_workspace.projects ADD COLUMN binding_revision bigint NOT NULL DEFAULT 1 CHECK(binding_revision>0);
ALTER TABLE pm_workspace.features
 ADD COLUMN binding_mode text NOT NULL DEFAULT 'inherit',
 ADD COLUMN tracker_override_id bigint,
 ADD COLUMN binding_revision bigint NOT NULL DEFAULT 1 CHECK(binding_revision>0),
 ADD CONSTRAINT feature_binding_valid CHECK (
  (binding_mode='inherit' AND tracker_override_id IS NULL) OR
  (binding_mode='override' AND parent_project_id IS NOT NULL AND tracker_override_id IS NOT NULL AND tracker_override_id>0));
CREATE INDEX feature_override_destination ON pm_workspace.features(tracker_override_id) WHERE tracker_override_id IS NOT NULL;
GRANT UPDATE(binding_mode,tracker_override_id) ON pm_workspace.features TO iam_provisioner;
CREATE POLICY feature_binding_control ON pm_workspace.features FOR UPDATE TO iam_provisioner
 USING(parent_project_id IS NOT NULL) WITH CHECK(parent_project_id IS NOT NULL);
-- Old table-wide writer grants must not convey authority over new settings.
DO $$
DECLARE writer name; cols text;
BEGIN
 SELECT string_agg(quote_ident(attname),',') INTO cols FROM pg_attribute
 WHERE attrelid='pm_workspace.features'::regclass AND attnum>0 AND NOT attisdropped
 AND attname NOT IN ('binding_mode','tracker_override_id','binding_revision');
 FOR writer IN SELECT DISTINCT grantee FROM information_schema.role_table_grants
  WHERE table_schema='pm_workspace' AND table_name='features' AND privilege_type='UPDATE'
   AND grantee IN ('iam_application','iam_worker','autopm_p3_reviewer')
 LOOP
  EXECUTE format('REVOKE UPDATE ON pm_workspace.features FROM %I',writer);
  EXECUTE format('GRANT UPDATE(%s) ON pm_workspace.features TO %I',cols,writer);
 END LOOP;
END $$;

CREATE FUNCTION pm_workspace.effective_tracker(binding_mode text,tracker_override_id bigint,tracker_project_id bigint)
RETURNS bigint LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
 SELECT CASE binding_mode WHEN 'inherit' THEN tracker_project_id WHEN 'override' THEN tracker_override_id END
$$;
CREATE FUNCTION pm_workspace.effective_tracker(f pm_workspace.features,p pm_workspace.projects)
RETURNS bigint LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
 SELECT pm_workspace.effective_tracker(f.binding_mode,f.tracker_override_id,p.tracker_project_id)
$$;

-- A reservation survives deletion of a projection or publication receipt.
CREATE TABLE pm_workspace.tracker_package_owners (
 instance text NOT NULL,wp_id bigint NOT NULL,feature_id uuid NOT NULL REFERENCES pm_workspace.features(id),
 PRIMARY KEY(instance,wp_id)
);
CREATE INDEX package_owners_feature ON pm_workspace.tracker_package_owners(feature_id);
REVOKE ALL ON pm_workspace.tracker_package_owners FROM PUBLIC;
ALTER TABLE pm_workspace.tracker_package_owners ENABLE ROW LEVEL SECURITY;
ALTER TABLE pm_workspace.tracker_package_owners FORCE ROW LEVEL SECURITY;
INSERT INTO pm_workspace.tracker_package_owners
 SELECT 'local-openproject',wp_id,project FROM pm_workspace.package_links
 UNION SELECT 'local-openproject',tracker_wp_id,project_id FROM pm_planning.stories WHERE tracker_wp_id IS NOT NULL
 UNION SELECT 'local-openproject',tracker_wp_id,project_id FROM pm_planning.epics WHERE tracker_wp_id IS NOT NULL
 UNION SELECT 'local-openproject',p.tracker_id,r.project FROM pm_proposal.receipts p JOIN pm_proposal.runs r ON r.id=p.run WHERE p.tracker_id IS NOT NULL
 UNION SELECT 'local-openproject',(i.value->>'id')::bigint,f.id FROM pm_workspace.features f CROSS JOIN LATERAL
  jsonb_each(CASE WHEN jsonb_typeof(f.content->'items')='object' THEN f.content->'items' ELSE '{}'::jsonb END) i
  WHERE i.value->>'id' ~ '^[0-9]{1,15}$';

CREATE FUNCTION pm_workspace.destination_conflict(owner_id uuid,dest bigint) RETURNS boolean
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT EXISTS(SELECT FROM pm_workspace.projects WHERE tracker_project_id=dest AND id<>owner_id)
 OR EXISTS(SELECT FROM iam.tracker_project_links t JOIN pm_workspace.features f ON t.project_id=f.id
  WHERE t.tracker_instance='local-openproject' AND t.tracker_project_id=dest AND coalesce(f.parent_project_id,f.id)<>owner_id)
 OR EXISTS(SELECT FROM pm_workspace.features WHERE tracker_override_id=dest AND parent_project_id<>owner_id)
 OR EXISTS(SELECT FROM pm_workspace.features f LEFT JOIN pm_planning.project_modes m ON m.project_id=f.id
  WHERE coalesce(f.parent_project_id,f.id)<>owner_id AND (m.tracker_project_id=dest
   OR f.content#>>'{settings,openProjectId}'=dest::text OR f.content#>>'{openProject,id}'=dest::text))
$$;

CREATE FUNCTION pm_workspace.binding_blockers(fid uuid) RETURNS text[]
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT ARRAY(
 SELECT 'Verified IAM tracker link. Preserve its destination.' FROM iam.tracker_project_links WHERE project_id=fid
 UNION ALL SELECT 'Publication approval '||id||'. Resolve it before changing destinations.' FROM pm_proposal.runs
  WHERE project=fid AND approval ? 'publication'
 UNION ALL SELECT 'Archived Feature. Restore it before changing the destination.' WHERE EXISTS(
  SELECT FROM pm_workspace.features WHERE id=fid AND content->'archived'='true'::jsonb)
 UNION ALL SELECT 'Published or linked work package #'||wp_id||'. Keep this destination.' FROM pm_workspace.tracker_package_owners WHERE feature_id=fid
 UNION ALL SELECT 'Registered epic #'||tracker_wp_id||'. Keep this destination.' FROM pm_planning.epic_registry WHERE project_id=fid
 UNION ALL SELECT 'Execution '||id||' is active. Wait for completion or revocation.' FROM iam.execution_authorizations
  WHERE project_id=fid AND revoked_at IS NULL AND expires_at>clock_timestamp()
 UNION ALL SELECT 'Foundation execution is enrolled. Preserve its destination and review execution authority.'
  FROM pm_workspace.features WHERE id=fid AND jsonb_typeof(content->'foundationExecution')='object'
 UNION ALL SELECT 'Execution job '||j.key||' is '||(j.value->>'state')||'. Complete or reconcile the job first.'
  FROM pm_workspace.features f CROSS JOIN LATERAL jsonb_each(
   CASE WHEN jsonb_typeof(f.content->'jobs')='object' THEN f.content->'jobs' ELSE '{}'::jsonb END) j
  WHERE f.id=fid AND j.value->>'state' IN ('dispatch_pending','dispatch_failed','queued','running','interrupted')
 UNION ALL SELECT 'Lifecycle operation '||id||' is '||state||'. Wait for completion.' FROM pm_workspace.lifecycle_operations
  WHERE project=fid AND state IN ('queued','running')
 UNION ALL SELECT 'Planning operation '||id||' is '||status||'. Finish or cancel it.' FROM pm_planning.operations
  WHERE project_id=fid AND status IN ('queued','running','needs_retry')
 UNION ALL SELECT 'Planning publication '||id||' is '||state||'. Reconcile it first.' FROM pm_planning.write_intents
  WHERE project_id=fid AND (state<>'abandoned' OR send_started_at IS NOT NULL)
 UNION ALL SELECT 'Publication receipt '||local_id||' is '||p.state||'. Reconcile it first.' FROM pm_proposal.receipts p
  JOIN pm_proposal.runs r ON r.id=p.run WHERE r.project=fid AND p.tracker_id IS NULL
 UNION ALL SELECT 'Publication intent '||i.resource_id||'. Reconcile it first.' FROM pm_proposal.write_intents i
  JOIN pm_proposal.runs r ON r.id=i.run_id WHERE r.project=fid
 UNION ALL SELECT 'Planning transition in progress. Finish it first.' FROM pm_planning.project_modes WHERE project_id=fid AND draining
 )
$$;
REVOKE ALL ON FUNCTION pm_workspace.destination_conflict(uuid,bigint),pm_workspace.binding_blockers(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION pm_workspace.destination_conflict(uuid,bigint),pm_workspace.binding_blockers(uuid) TO iam_provisioner;

CREATE FUNCTION pm_workspace.check_tracker_destination(owner_id uuid,dest bigint) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 IF dest IS NULL THEN RETURN; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('feature-tracker:local-openproject:'||dest::text,0));
 IF pm_workspace.destination_conflict(owner_id,dest) THEN
  RAISE EXCEPTION 'OpenProject destination belongs to another Project' USING ERRCODE='23514';
 END IF;
END $$;
CREATE FUNCTION pm_workspace.guard_tracker_change(fid uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE reasons text[];
BEGIN
 IF NOT pg_try_advisory_xact_lock(hashtext('publish-project:'||fid)) THEN
  RAISE EXCEPTION 'Feature % is publishing. Wait for completion.',fid USING ERRCODE='23514';
 END IF;
 reasons:=pm_workspace.binding_blockers(fid);
 IF cardinality(reasons)>0 THEN
  RAISE EXCEPTION 'Feature % cannot change OpenProject destination. %',fid,array_to_string(reasons,' ') USING ERRCODE='23514';
 END IF;
END $$;

CREATE FUNCTION pm_workspace.guard_default_destination() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE child uuid;
BEGIN
 IF TG_OP='UPDATE' AND OLD.tracker_project_id IS NOT DISTINCT FROM NEW.tracker_project_id THEN RETURN NEW; END IF;
 IF NEW.archived_at IS NOT NULL THEN RAISE EXCEPTION 'Restore archived Project first' USING ERRCODE='23514'; END IF;
 PERFORM pm_workspace.check_tracker_destination(NEW.id,NEW.tracker_project_id);
 IF TG_OP='UPDATE' THEN
  FOR child IN SELECT id FROM pm_workspace.features WHERE parent_project_id=NEW.id AND binding_mode='inherit' ORDER BY id FOR UPDATE LOOP
   PERFORM pm_workspace.guard_tracker_change(child);
  END LOOP;
  NEW.binding_revision:=OLD.binding_revision+1;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER guard_default_destination BEFORE INSERT OR UPDATE OF tracker_project_id ON pm_workspace.projects
 FOR EACH ROW EXECUTE FUNCTION pm_workspace.guard_default_destination();

CREATE FUNCTION pm_workspace.refresh_inheriting_features() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 UPDATE pm_workspace.features SET binding_revision=binding_revision+1
 WHERE parent_project_id=NEW.id AND binding_mode='inherit';
 RETURN NEW;
END $$;
CREATE TRIGGER refresh_inheriting_features AFTER UPDATE OF tracker_project_id ON pm_workspace.projects
 FOR EACH ROW WHEN (OLD.tracker_project_id IS DISTINCT FROM NEW.tracker_project_id)
 EXECUTE FUNCTION pm_workspace.refresh_inheriting_features();

CREATE FUNCTION pm_workspace.guard_feature_destination() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE p pm_workspace.projects; dest bigint; previous bigint; attaching boolean; changed boolean; hint text; link text;
BEGIN
 IF TG_OP='INSERT' AND (NEW.binding_mode<>'inherit' OR NEW.binding_revision<>1) THEN
  RAISE EXCEPTION 'New Features must inherit their default' USING ERRCODE='23514';
 END IF;
 hint:=nullif(NEW.content#>>'{settings,openProjectId}','');
 link:=nullif(NEW.content#>>'{openProject,id}','');
 IF NEW.parent_project_id IS NULL THEN
  IF hint IS NOT NULL THEN PERFORM pm_workspace.check_tracker_destination(NEW.id,hint::bigint); END IF;
  IF link IS NOT NULL THEN PERFORM pm_workspace.check_tracker_destination(NEW.id,link::bigint); END IF;
  RETURN NEW;
 END IF;
 attaching:=TG_OP='INSERT' OR OLD.parent_project_id IS NULL;
 changed:=attaching OR (OLD.binding_mode,OLD.tracker_override_id) IS DISTINCT FROM (NEW.binding_mode,NEW.tracker_override_id);
 IF changed OR NEW.binding_revision<>OLD.binding_revision THEN
  SELECT * INTO STRICT p FROM pm_workspace.projects WHERE id=NEW.parent_project_id FOR SHARE;
 ELSE
  IF hint IS NOT DISTINCT FROM nullif(OLD.content#>>'{settings,openProjectId}','')
    AND link IS NOT DISTINCT FROM nullif(OLD.content#>>'{openProject,id}','') THEN RETURN NEW; END IF;
  SELECT * INTO STRICT p FROM pm_workspace.projects WHERE id=NEW.parent_project_id;
 END IF;
 dest:=pm_workspace.effective_tracker(NEW,p);
 IF changed THEN
  IF p.archived_at IS NOT NULL OR NEW.content->'archived'='true'::jsonb THEN
   RAISE EXCEPTION 'Restore archived Feature or Project first' USING ERRCODE='23514';
  END IF;
  PERFORM pm_workspace.check_tracker_destination(p.id,dest);
  IF NOT attaching THEN
   previous:=pm_workspace.effective_tracker(OLD,p);
   NEW.binding_revision:=OLD.binding_revision+1;
   IF previous IS DISTINCT FROM dest THEN PERFORM pm_workspace.guard_tracker_change(NEW.id); END IF;
  END IF;
 END IF;
 IF attaching OR (changed AND previous IS DISTINCT FROM dest) OR (NOT changed AND NEW.binding_revision<>OLD.binding_revision) THEN
  NEW.content:=(NEW.content-'openProject') #- '{settings,openProjectId}';
  IF dest IS NOT NULL THEN NEW.content:=jsonb_set(NEW.content,'{openProject}',jsonb_build_object('id',dest)); END IF;
  NEW.version:=NEW.version+1;
  NEW.updated_at:=now();
 ELSIF (hint IS NOT NULL AND hint IS DISTINCT FROM dest::text) OR link IS DISTINCT FROM dest::text THEN
  RAISE EXCEPTION 'Feature tracker content conflicts with its effective destination' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER guard_feature_destination BEFORE INSERT OR UPDATE OF parent_project_id,binding_revision,binding_mode,tracker_override_id,content ON pm_workspace.features
 FOR EACH ROW EXECUTE FUNCTION pm_workspace.guard_feature_destination();

CREATE OR REPLACE FUNCTION pm_workspace.assert_feature_tracker_binding() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE parent uuid; dest bigint;
BEGIN
 SELECT f.parent_project_id,pm_workspace.effective_tracker(f,p) INTO parent,dest
 FROM pm_workspace.features f LEFT JOIN pm_workspace.projects p ON p.id=f.parent_project_id
 WHERE f.id=NEW.project_id FOR SHARE OF f;
 IF parent IS NOT NULL AND TG_OP='INSERT' AND NEW.tracker_project_id IS NULL THEN NEW.tracker_project_id:=dest; END IF;
 IF parent IS NOT NULL AND dest IS DISTINCT FROM NEW.tracker_project_id THEN
  RAISE EXCEPTION 'Planning destination conflicts with Feature configuration' USING ERRCODE='23514';
 END IF;
 IF NEW.tracker_project_id IS NOT NULL THEN
  NEW.tracker_instance:=coalesce(NEW.tracker_instance,'local-openproject');
  IF NEW.tracker_instance<>'local-openproject' THEN RAISE EXCEPTION 'Unsupported OpenProject instance' USING ERRCODE='23514'; END IF;
  PERFORM pm_workspace.check_tracker_destination(coalesce(parent,NEW.project_id),NEW.tracker_project_id);
 END IF;
 RETURN NEW;
END $$;

CREATE FUNCTION pm_workspace.refresh_feature_planning() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE dest bigint;
BEGIN
 IF NEW.parent_project_id IS NULL OR (TG_OP='UPDATE' AND OLD.parent_project_id IS NOT NULL AND OLD.binding_revision=NEW.binding_revision) THEN RETURN NEW; END IF;
 SELECT pm_workspace.effective_tracker(NEW,p) INTO dest FROM pm_workspace.projects p WHERE p.id=NEW.parent_project_id;
 INSERT INTO pm_planning.project_modes AS m(project_id,tracker_instance,tracker_project_id)
 VALUES(NEW.id,CASE WHEN dest IS NOT NULL THEN 'local-openproject' END,dest)
 ON CONFLICT(project_id) DO UPDATE SET tracker_project_id=excluded.tracker_project_id,tracker_instance=excluded.tracker_instance,
  epoch=m.epoch+1,changed_at=now() WHERE m.tracker_project_id IS DISTINCT FROM excluded.tracker_project_id;
 RETURN NEW;
END $$;
CREATE TRIGGER refresh_feature_planning AFTER INSERT OR UPDATE ON pm_workspace.features
 FOR EACH ROW EXECUTE FUNCTION pm_workspace.refresh_feature_planning();

-- Fill only missing projections. Preserve existing mode epochs, types and status maps.
UPDATE pm_workspace.features f SET content=jsonb_set(f.content,'{openProject}',
 coalesce(nullif(f.content->'openProject','null'::jsonb),'{}'::jsonb)||jsonb_build_object('id',p.tracker_project_id)),
 version=f.version+1,updated_at=now()
FROM pm_workspace.projects p WHERE p.id=f.parent_project_id AND p.tracker_project_id IS NOT NULL
 AND nullif(f.content#>>'{openProject,id}','') IS NULL;
INSERT INTO pm_planning.project_modes AS m(project_id,tracker_instance,tracker_project_id)
 SELECT f.id,'local-openproject',p.tracker_project_id FROM pm_workspace.features f
 JOIN pm_workspace.projects p ON p.id=f.parent_project_id WHERE p.tracker_project_id IS NOT NULL
 ON CONFLICT(project_id) DO UPDATE SET tracker_project_id=excluded.tracker_project_id,tracker_instance=excluded.tracker_instance
 WHERE m.tracker_project_id IS NULL OR m.tracker_instance IS NULL;

CREATE FUNCTION pm_workspace.reserve_package(fid uuid,wp bigint) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE parent uuid; dest bigint;
BEGIN
 IF wp IS NULL THEN RETURN; END IF;
 SELECT f.parent_project_id,pm_workspace.effective_tracker(f,p) INTO STRICT parent,dest FROM pm_workspace.features f
 LEFT JOIN pm_workspace.projects p ON p.id=f.parent_project_id WHERE f.id=fid FOR SHARE OF f;
 IF parent IS NOT NULL AND dest IS NULL THEN RAISE EXCEPTION 'Configure the OpenProject destination before linking work packages' USING ERRCODE='23514'; END IF;
 INSERT INTO pm_workspace.tracker_package_owners(instance,wp_id,feature_id) VALUES('local-openproject',wp,fid) ON CONFLICT DO NOTHING;
 IF NOT FOUND AND NOT EXISTS(SELECT FROM pm_workspace.tracker_package_owners WHERE instance='local-openproject' AND wp_id=wp AND feature_id=fid) THEN
  RAISE EXCEPTION 'Work package already belongs to another Feature' USING ERRCODE='23514';
 END IF;
END $$;
CREATE FUNCTION pm_workspace.record_tracker_owner() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE fid uuid; wp bigint;
BEGIN
 CASE TG_TABLE_NAME
 WHEN 'features' THEN
  IF TG_OP='UPDATE' AND OLD.content->'items' IS NOT DISTINCT FROM NEW.content->'items' THEN RETURN NEW; END IF;
  IF jsonb_typeof(NEW.content->'items')='object' THEN
   FOR wp IN SELECT (i.value->>'id')::bigint FROM jsonb_each(NEW.content->'items') i WHERE i.value->>'id' ~ '^[0-9]{1,15}$' LOOP
    PERFORM pm_workspace.reserve_package(NEW.id,wp);
   END LOOP;
  END IF;
 WHEN 'package_links' THEN PERFORM pm_workspace.reserve_package(NEW.project,NEW.wp_id);
 WHEN 'receipts' THEN
  SELECT project INTO STRICT fid FROM pm_proposal.runs WHERE id=NEW.run;
  PERFORM pm_workspace.reserve_package(fid,NEW.tracker_id);
 ELSE PERFORM pm_workspace.reserve_package(NEW.project_id,NEW.tracker_wp_id);
 END CASE;
 RETURN NEW;
END $$;
CREATE TRIGGER record_feature_packages AFTER INSERT OR UPDATE OF content ON pm_workspace.features
 FOR EACH ROW EXECUTE FUNCTION pm_workspace.record_tracker_owner();
CREATE TRIGGER record_link_packages AFTER INSERT OR UPDATE ON pm_workspace.package_links
 FOR EACH ROW EXECUTE FUNCTION pm_workspace.record_tracker_owner();
CREATE TRIGGER record_story_packages AFTER INSERT OR UPDATE OF project_id,tracker_wp_id ON pm_planning.stories
 FOR EACH ROW EXECUTE FUNCTION pm_workspace.record_tracker_owner();
CREATE TRIGGER record_epic_packages AFTER INSERT OR UPDATE OF project_id,tracker_wp_id ON pm_planning.epics
 FOR EACH ROW EXECUTE FUNCTION pm_workspace.record_tracker_owner();
CREATE TRIGGER record_receipt_packages AFTER INSERT OR UPDATE OF run,tracker_id ON pm_proposal.receipts
 FOR EACH ROW EXECUTE FUNCTION pm_workspace.record_tracker_owner();

REVOKE ALL ON FUNCTION pm_workspace.reserve_package(uuid,bigint),pm_workspace.record_tracker_owner(),
 pm_workspace.check_tracker_destination(uuid,bigint),pm_workspace.guard_tracker_change(uuid),
 pm_workspace.guard_default_destination(),pm_workspace.refresh_inheriting_features(),
 pm_workspace.guard_feature_destination(),pm_workspace.refresh_feature_planning() FROM PUBLIC;
COMMIT;
