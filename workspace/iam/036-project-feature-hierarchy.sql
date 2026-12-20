BEGIN;

CREATE TABLE pm_workspace.projects (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 workspace_id uuid NOT NULL REFERENCES iam.workspaces(id),
 name text NOT NULL,
 description text NOT NULL DEFAULT '',
 tracker_project_id bigint UNIQUE CHECK (tracker_project_id > 0),
 guidance jsonb NOT NULL DEFAULT '{}',
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now(),
 updated_by uuid NOT NULL REFERENCES pm_workspace.users(identity_id),
 archived_at timestamptz,
 UNIQUE (id,workspace_id)
);
CREATE INDEX parent_projects_workspace ON pm_workspace.projects(workspace_id);

-- Existing delivery UUIDs continue to anchor approvals, package links and IAM.
ALTER TABLE pm_workspace.features ADD COLUMN parent_project_id uuid;
ALTER TABLE pm_workspace.features ADD CONSTRAINT feature_project_workspace
 FOREIGN KEY (parent_project_id,workspace_id) REFERENCES pm_workspace.projects(id,workspace_id);
ALTER TABLE pm_workspace.features ADD CHECK (parent_project_id IS NULL OR workspace_id IS NOT NULL);
CREATE INDEX features_parent_project ON pm_workspace.features(parent_project_id);

CREATE TABLE pm_workspace.workspace_guidance (
 workspace_id uuid PRIMARY KEY REFERENCES iam.workspaces(id),
 guidance jsonb NOT NULL,
 updated_at timestamptz NOT NULL DEFAULT now(),
 updated_by uuid NOT NULL REFERENCES pm_workspace.users(identity_id)
);
CREATE TABLE pm_workspace.hierarchy_create_receipts (
 actor_id uuid NOT NULL REFERENCES pm_workspace.users(identity_id),
 kind text NOT NULL CHECK (kind IN ('project','feature')),
 scope_id uuid NOT NULL,
 request_key text NOT NULL,
 fingerprint text NOT NULL,
 entity_id uuid NOT NULL,
 PRIMARY KEY(actor_id,kind,scope_id,request_key)
);

REVOKE ALL ON pm_workspace.projects,pm_workspace.workspace_guidance,pm_workspace.hierarchy_create_receipts FROM PUBLIC;
GRANT SELECT,INSERT,UPDATE ON pm_workspace.projects,pm_workspace.workspace_guidance TO iam_provisioner;
GRANT SELECT,INSERT ON pm_workspace.hierarchy_create_receipts TO iam_provisioner;
ALTER TABLE pm_workspace.hierarchy_create_receipts ENABLE ROW LEVEL SECURITY;
ALTER TABLE pm_workspace.hierarchy_create_receipts FORCE ROW LEVEL SECURITY;
CREATE POLICY hierarchy_receipt_control ON pm_workspace.hierarchy_create_receipts TO iam_provisioner
 USING(true) WITH CHECK(true);
GRANT SELECT(id,workspace_id,archived_at) ON pm_workspace.projects TO iam_project_creator;
GRANT SELECT(parent_project_id),UPDATE(parent_project_id,name) ON pm_workspace.features TO iam_project_creator;
GRANT EXECUTE ON FUNCTION iam.project_access(uuid,uuid,boolean) TO iam_project_creator;
CREATE POLICY iam_project_creator_attach ON pm_workspace.features FOR UPDATE TO iam_project_creator
 USING (parent_project_id IS NULL) WITH CHECK (parent_project_id IS NOT NULL);

CREATE FUNCTION iam.create_interface_feature(parent_id uuid, label text, settings jsonb) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE workspace uuid;
 feature uuid;
BEGIN
 SELECT workspace_id INTO workspace FROM pm_workspace.projects WHERE id=parent_id AND archived_at IS NULL;
 IF NOT FOUND THEN RAISE EXCEPTION 'Active parent Project required'; END IF;
 feature:=iam.create_interface_project(workspace,settings);
 UPDATE pm_workspace.features SET parent_project_id=parent_id,name=label WHERE id=feature;
 IF NOT FOUND THEN RAISE EXCEPTION 'Feature parent attachment failed'; END IF;
 RETURN feature;
END $$;
GRANT CREATE ON SCHEMA iam TO iam_project_creator;
ALTER FUNCTION iam.create_interface_feature(uuid,text,jsonb) OWNER TO iam_project_creator;
REVOKE CREATE ON SCHEMA iam FROM iam_project_creator;
REVOKE ALL ON FUNCTION iam.create_interface_feature(uuid,text,jsonb),iam.create_interface_project(uuid,jsonb) FROM PUBLIC,iam_provisioner;
GRANT EXECUTE ON FUNCTION iam.create_interface_feature(uuid,text,jsonb) TO iam_provisioner;
CREATE FUNCTION pm_workspace.keep_feature_parent() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
 IF OLD.parent_project_id IS DISTINCT FROM NEW.parent_project_id AND
    (OLD.parent_project_id IS NOT NULL OR current_user<>'iam_project_creator') THEN
  RAISE EXCEPTION 'Feature parent is immutable' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER feature_parent_immutable BEFORE UPDATE OF parent_project_id ON pm_workspace.features
 FOR EACH ROW EXECUTE FUNCTION pm_workspace.keep_feature_parent();

CREATE TABLE pm_workspace.project_connections (
 project uuid PRIMARY KEY REFERENCES pm_workspace.projects(id),
 workspace_path text NOT NULL,
 feedback_path text NOT NULL,
 snapshots_path text NOT NULL,
 sealed text NOT NULL
);
REVOKE ALL ON pm_workspace.project_connections FROM PUBLIC;
GRANT SELECT,INSERT,UPDATE,DELETE ON pm_workspace.project_connections TO iam_provisioner;
GRANT SELECT ON pm_workspace.project_connections TO iam_application,iam_worker;
ALTER TABLE pm_workspace.project_connections ENABLE ROW LEVEL SECURITY;
ALTER TABLE pm_workspace.project_connections FORCE ROW LEVEL SECURITY;
CREATE POLICY project_connection_control ON pm_workspace.project_connections TO iam_provisioner
 USING (true) WITH CHECK (true);
CREATE POLICY project_connection_feature_read ON pm_workspace.project_connections FOR SELECT TO iam_application,iam_worker
 USING (EXISTS (SELECT 1 FROM pm_workspace.features f WHERE f.parent_project_id=project_connections.project));

CREATE TABLE pm_workspace.project_repositories (
 repository_id text PRIMARY KEY CHECK (length(repository_id) BETWEEN 1 AND 240),
 project uuid NOT NULL REFERENCES pm_workspace.projects(id)
);
CREATE INDEX project_repositories_project ON pm_workspace.project_repositories(project);
REVOKE ALL ON pm_workspace.project_repositories FROM PUBLIC;
GRANT SELECT,INSERT,DELETE ON pm_workspace.project_repositories TO iam_provisioner;

-- Existing dispatchers already honor execution_controls before claiming work.
CREATE FUNCTION pm_workspace.hold_archived_delivery() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 IF TG_TABLE_NAME='projects' THEN
  INSERT INTO pm_workspace.execution_controls(project,state,actor)
   SELECT id,'paused',NEW.updated_by::text FROM pm_workspace.features WHERE parent_project_id=NEW.id
   ON CONFLICT(project) DO UPDATE SET state='paused',actor=excluded.actor,updated_at=now()
   WHERE execution_controls.state='running';
 ELSE
  INSERT INTO pm_workspace.execution_controls(project,state,actor) VALUES(NEW.id,'paused','archive')
   ON CONFLICT(project) DO UPDATE SET state='paused',actor=excluded.actor,updated_at=now()
   WHERE execution_controls.state='running';
 END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION pm_workspace.hold_archived_delivery() FROM PUBLIC;
CREATE TRIGGER archive_project_holds_delivery AFTER UPDATE OF archived_at ON pm_workspace.projects
 FOR EACH ROW WHEN (OLD.archived_at IS NULL AND NEW.archived_at IS NOT NULL)
 EXECUTE FUNCTION pm_workspace.hold_archived_delivery();
CREATE TRIGGER archive_feature_holds_delivery AFTER UPDATE OF content ON pm_workspace.features
 FOR EACH ROW WHEN (OLD.content->'archived' IS DISTINCT FROM 'true'::jsonb AND NEW.content->'archived'='true'::jsonb)
 EXECUTE FUNCTION pm_workspace.hold_archived_delivery();

CREATE FUNCTION pm_workspace.assert_feature_admission() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE
 feature uuid;
 parent uuid;
 archived boolean;
 parent_archived boolean;
BEGIN
 feature:=(to_jsonb(NEW)->>TG_ARGV[0])::uuid;
 SELECT parent_project_id,coalesce(content->'archived'='true'::jsonb,false)
 INTO parent,archived FROM pm_workspace.features WHERE id=feature FOR SHARE;
 IF parent IS NOT NULL THEN
  SELECT archived_at IS NOT NULL INTO parent_archived FROM pm_workspace.projects WHERE id=parent FOR SHARE;
  archived:=archived OR parent_archived;
 END IF;
 IF archived THEN RAISE EXCEPTION 'Feature or parent Project is archived' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION pm_workspace.assert_feature_admission() FROM PUBLIC;
CREATE TRIGGER feature_execution_admission BEFORE INSERT ON iam.execution_authorizations
 FOR EACH ROW EXECUTE FUNCTION pm_workspace.assert_feature_admission('project_id');
CREATE TRIGGER feature_lifecycle_admission BEFORE INSERT ON pm_workspace.lifecycle_operations
 FOR EACH ROW EXECUTE FUNCTION pm_workspace.assert_feature_admission('project');
COMMIT;
