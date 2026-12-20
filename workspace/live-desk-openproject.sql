BEGIN;
CREATE OR REPLACE FUNCTION pm_live.enqueue_tracker(input jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pm_live AS $$
DECLARE workspace uuid; matches integer; kind text; uid text; item text; revision text; summary text; envelope jsonb; change record;
BEGIN
 item:=input->>'work_package_id';revision:=input->>'lock_version';
 IF item !~ '^[0-9]+$' OR revision !~ '^[0-9]+$' THEN RAISE EXCEPTION 'Confirmed tracker identity required';END IF;
 kind:=CASE coalesce(nullif(input->>'event_type',''),'work_package.observed')
 WHEN 'work_package.observed' THEN 'op.observed'
 WHEN 'work_package.created' THEN 'op.created' WHEN 'work_package.updated' THEN 'op.updated'
 WHEN 'work_package.status_changed' THEN 'op.status_changed' WHEN 'work_package.assignment_changed' THEN 'op.assignment_changed'
 WHEN 'work_package.relationship_changed' THEN 'op.relation_changed' WHEN 'work_package.comment' THEN 'op.comment'
 WHEN 'work_package.deleted' THEN 'op.deleted' ELSE NULL END;
 IF kind='op.created' AND input->>'source'='poll' THEN kind:='op.observed';END IF;
 IF kind IN ('op.created','op.observed') AND input->>'authoritative_action'='work_package:updated' THEN kind:='op.updated';END IF;
 IF kind='op.observed' AND input->>'authoritative_action'='work_package:created' THEN kind:='op.created';END IF;
 IF kind IS NULL THEN RETURN jsonb_build_object('ignored',true); END IF;
 SELECT count(*),min(id::text)::uuid INTO matches,workspace FROM (
 SELECT p.id FROM pm_workspace.features p WHERE coalesce(p.content->'openProject'->>'id',nullif(p.content->'settings'->>'openProjectId',''))=input->>'project_id'
 UNION SELECT m.project_id AS id FROM pm_planning.project_modes m WHERE m.tracker_project_id::text=input->>'project_id') bound;
 IF matches<>1 THEN RETURN jsonb_build_object('unbound',true);END IF;
 uid:='openproject:'||(input->>'project_id')||':'||item||':'||coalesce(input->>'authoritative_activity_id',revision)||':'||replace(kind,'op.','');
 summary:=left(coalesce(input->>'subject',''),300);
 IF input->>'status' IS NOT NULL THEN summary:=summary||chr(10)||'Status: '||left(input->>'status',200);END IF;
 IF input->>'priority' IS NOT NULL THEN summary:=summary||chr(10)||'Priority: '||left(input->>'priority',200);END IF;
 FOR change IN SELECT * FROM jsonb_each(coalesce(input->'changes','{}'::jsonb)) LOOP
  IF change.key IN ('subject','status','priority','assignee','parent_id','acceptance_criteria') THEN
   summary:=summary||chr(10)||replace(change.key,'_',' ')||': '||left(coalesce(change.value->>'from','Not recorded'),300)||' → '||left(coalesce(change.value->>'to','Not recorded'),300);
  END IF;
 END LOOP;
 summary:=regexp_replace(summary,'(api[_ -]?key|password|secret|token)[[:space:]]*[=:][^'||chr(10)||']*','[redacted credential]','gi');
 summary:=regexp_replace(summary,'(sk-|gh[pousr]_|github_pat_)[A-Za-z0-9_-]+','[redacted]','g');
 envelope:=jsonb_build_object('event_uid',uid,'schema_version',1,'project_id',workspace,'activity_id','openproject:'||item||':'||revision,'source','openproject','type',kind,
 'occurred_at',coalesce(input->>'updated_at',input->>'observed_at',clock_timestamp()::text),
 'epic_id',CASE WHEN input->>'type'='Epic' THEN item ELSE input->>'parent_id' END,
 'work_package_id',item,'story_id',CASE WHEN input->>'type'='User Story' THEN item END,'payload',jsonb_build_object('summary',summary));
 INSERT INTO pm_live.tracker_history_queue(project_id,work_package_id,requested_revision) VALUES(workspace,item,revision::integer) ON CONFLICT(project_id,work_package_id) DO UPDATE SET requested_revision=greatest(pm_live.tracker_history_queue.requested_revision,excluded.requested_revision),state=CASE WHEN pm_live.tracker_history_queue.state='complete' OR excluded.requested_revision>pm_live.tracker_history_queue.requested_revision THEN 'pending' ELSE pm_live.tracker_history_queue.state END,available_at=CASE WHEN pm_live.tracker_history_queue.state='complete' THEN now() ELSE pm_live.tracker_history_queue.available_at END;
 INSERT INTO pm_live.outbox(id,project_id,envelope) VALUES(uid,workspace,envelope) ON CONFLICT DO NOTHING;
 RETURN jsonb_build_object('committed',true,'event_uid',uid);
END $$;
REVOKE ALL ON FUNCTION pm_live.enqueue_tracker(jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION pm_live.enqueue_tracker(jsonb) TO autopm_p3_reviewer,autopm_p3_agent;
COMMIT;
