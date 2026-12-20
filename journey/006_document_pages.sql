BEGIN;
CREATE TABLE IF NOT EXISTS journey.outline_bindings (
 project_id bigint PRIMARY KEY REFERENCES journey.project_config,
 service_url text NOT NULL, host_url text NOT NULL, collection_name text NOT NULL, collection_id uuid
);
CREATE TABLE journey.document_plans (
 project_id bigint NOT NULL, idea_id uuid NOT NULL, outline_version int NOT NULL, page_key text NOT NULL,
 document_id uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(), parent_id uuid, collection_id uuid NOT NULL,
 request jsonb NOT NULL, PRIMARY KEY(project_id,idea_id,page_key),
 FOREIGN KEY(project_id,idea_id,outline_version) REFERENCES journey.outline_versions
);
CREATE TRIGGER immutable_page_plan BEFORE UPDATE OR DELETE OR TRUNCATE ON journey.document_plans
 FOR EACH STATEMENT EXECUTE FUNCTION journey.immutable();
CREATE FUNCTION journey.plan_page(req jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,journey AS $$
DECLARE p bigint:=(req->>'project_id')::bigint; i uuid:=(req->>'idea_id')::uuid;
 k text:=req->>'page_key'; v integer:=(req->>'outline_version')::integer; parent uuid; c uuid; plan journey.document_plans;
BEGIN
 IF NOT EXISTS(SELECT 1 FROM journey.project_actors WHERE project_id=p AND login=session_user AND actor_type='agent') THEN RAISE EXCEPTION 'Unauthorized project'; END IF;
 IF coalesce(trim(k),'')='' OR coalesce(trim(req->>'title'),'')='' OR coalesce(trim(req->>'purpose'),'')=''
 THEN RAISE EXCEPTION 'Page requires stable key, title and purpose'; END IF;
 SELECT collection_id INTO STRICT c FROM journey.outline_bindings WHERE project_id=p AND collection_id IS NOT NULL;
 IF NOT EXISTS(SELECT 1 FROM journey.outline_versions WHERE project_id=p AND idea_id=i AND version=v) THEN RAISE EXCEPTION 'Approved outline version required'; END IF;
 IF req->>'parent_key' IS NOT NULL THEN
  SELECT d.document_id INTO STRICT parent FROM journey.document_plans d JOIN journey.pages pg ON pg.project_id=d.project_id AND pg.outline_id=d.document_id
  WHERE d.project_id=p AND d.idea_id=i AND d.page_key=req->>'parent_key' AND NOT pg.deleted_in_outline;
 END IF;
 INSERT INTO journey.document_plans(project_id,idea_id,outline_version,page_key,parent_id,collection_id,request) VALUES(p,i,v,k,parent,c,req)
 ON CONFLICT(project_id,idea_id,page_key) DO NOTHING;
 SELECT * INTO STRICT plan FROM journey.document_plans WHERE project_id=p AND idea_id=i AND page_key=k;
 IF plan.request<>req THEN RAISE EXCEPTION 'Conflicting page plan'; END IF;
 RETURN jsonb_build_object('id',plan.document_id,'collectionId',plan.collection_id,'parentDocumentId',plan.parent_id,
 'title',req->>'title','text',concat_ws(E'\n\n',req->>'purpose',nullif(req->>'open_questions','')),'publish',true);
END $$;
CREATE FUNCTION journey.confirm_page(p bigint, doc jsonb) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,journey AS $$
DECLARE plan journey.document_plans; rev text:=coalesce(doc->>'revision',doc->>'updatedAt');
BEGIN
 IF NOT EXISTS(SELECT 1 FROM journey.project_actors WHERE project_id=p AND login=session_user AND actor_type='agent') THEN RAISE EXCEPTION 'Unauthorized project'; END IF;
 SELECT * INTO STRICT plan FROM journey.document_plans WHERE project_id=p AND document_id=(doc->>'id')::uuid;
 IF (doc->>'collectionId')::uuid IS DISTINCT FROM plan.collection_id OR (doc->>'parentDocumentId')::uuid IS DISTINCT FROM plan.parent_id
 OR nullif(rev,'') IS NULL THEN RAISE EXCEPTION 'Outline page identity or revision mismatch'; END IF;
 INSERT INTO journey.pages(project_id,outline_id,revision,reviewed_revision) VALUES(p,plan.document_id,rev,rev) ON CONFLICT DO NOTHING;
 RETURN plan.document_id;
END $$;
REVOKE ALL ON FUNCTION journey.plan_page(jsonb),journey.confirm_page(bigint,jsonb) FROM PUBLIC;
COMMIT;
