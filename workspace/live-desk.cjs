const {validate,status,safeText,hash}=require('./live-desk-contracts.cjs');
const LOCK=78124609;
async function transaction(pool,fn){const c=await pool.connect();try{await c.query('BEGIN');const result=await fn(c);await c.query('COMMIT');return result;}catch(e){await c.query('ROLLBACK');throw e;}finally{c.release();}}
async function project(c,e,id){
 const f=e.functional;
 let eventStatus=status(e.type),orderedPreview=null,eventAt=e.occurred_at,gap=null;
 if(e.type==='feedback.commented')eventStatus=(await c.query('SELECT status FROM pm_live.activities WHERE project_id=$1 AND activity_id=$2',[e.project_id,e.activity_id])).rows[0]?.status||'waiting';
 if(e.output_id){
  const latest=(await c.query('SELECT type,occurred_at,functional FROM pm_live.events WHERE project_id=$1 AND output_id=$2 ORDER BY chunk_index DESC LIMIT 1',[e.project_id,e.output_id])).rows[0];
  eventStatus=status(latest.type);eventAt=latest.occurred_at;
  if(latest.type==='model.output.completed'){const sequence=(await c.query('SELECT count(chunk_index)::int AS count,max(chunk_index) AS maximum FROM pm_live.events WHERE project_id=$1 AND output_id=$2',[e.project_id,e.output_id])).rows[0];if(sequence.maximum!==null&&sequence.count!==sequence.maximum+1){gap={uid:'output-gap:'+e.output_id+':'+sequence.maximum,summary:'Some generated output has not arrived in the activity history. Saved work continues; review the deliverable while replay recovers.'};eventStatus='needs_attention';f.summary=gap.summary;}else if((await c.query("SELECT 1 FROM pm_live.events WHERE project_id=$1 AND event_uid LIKE $2 LIMIT 1",[e.project_id,'output-gap:'+e.output_id+':%'])).rowCount)f.summary=latest.functional.summary||'The generated output was recovered. Review the proposed result.';}

  const outputKind=(await c.query("SELECT functional->>'content_kind' AS kind FROM pm_live.events WHERE project_id=$1 AND output_id=$2 AND functional->>'text'<>'' ORDER BY chunk_index DESC LIMIT 1",[e.project_id,e.output_id])).rows[0]?.kind;if(outputKind)f.content_kind=outputKind;
  orderedPreview=(await c.query("SELECT left(string_agg(text,'' ORDER BY chunk_index),65536) AS preview FROM (SELECT functional->>'text' AS text,chunk_index FROM pm_live.events WHERE project_id=$1 AND output_id=$2 ORDER BY chunk_index LIMIT 512) p",[e.project_id,e.output_id])).rows[0].preview||'';
 }
 await c.query(`INSERT INTO pm_live.activities(project_id,activity_id,revision,title,status,epic_id,story_id,agent_id,started_at,updated_at,summary,preview,content_kind,ended_at,metrics,work_package_id)
 VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$9,$10,$11,$12,CASE WHEN $5 IN ('completed','cancelled','needs_attention') THEN $9::timestamptz END,$14::jsonb,$15)
 ON CONFLICT(project_id,activity_id) DO UPDATE SET revision=$3,title=CASE WHEN $16::text IS NULL THEN pm_live.activities.title ELSE $16 END,status=$5,work_package_id=coalesce($15,pm_live.activities.work_package_id),started_at=least(pm_live.activities.started_at,$9::timestamptz),updated_at=greatest(pm_live.activities.updated_at,$9::timestamptz),summary=CASE WHEN $10='' THEN pm_live.activities.summary ELSE $10 END,
 content_kind=CASE WHEN $11<>'' THEN $12 ELSE pm_live.activities.content_kind END,metrics=CASE WHEN $14::jsonb='{}'::jsonb THEN pm_live.activities.metrics ELSE $14::jsonb END,preview=CASE WHEN $13::text IS NULL THEN left(pm_live.activities.preview||$11,65536) ELSE $13 END,ended_at=CASE WHEN $5 IN ('completed','cancelled','needs_attention') THEN $9::timestamptz END`,
 [e.project_id,e.activity_id,id,f.activity_label||f.title,eventStatus,e.epic_id,e.story_id,e.agent_id,eventAt,f.summary,orderedPreview??f.text,f.content_kind,orderedPreview,JSON.stringify(f.metrics||{}),e.work_package_id,f.activity_label||null]);
 if(f.action_id&&/^(?:(clarification|approval)\.requested|execution\.failed|blocker\.raised|test\.failed)$/.test(e.type))await c.query(`INSERT INTO pm_live.actions(project_id,id,activity_id,revision,kind,question,context,artifact_id,artifact_version)
 VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT(project_id,id) DO NOTHING`,[e.project_id,f.action_id,e.activity_id,id,e.type==='execution.failed'?'retry':e.type.split('.')[0],f.question,f.context,f.artifact_id||null,f.artifact_version||null]);
 if(gap)await insert(c,validate({event_uid:gap.uid,project_id:e.project_id,activity_id:e.activity_id,source:'stream-integrity',type:'stream.gap_detected',payload:{summary:gap.summary}}));
 if(e.type==='blocker.resolved'&&f.action_id)await c.query("UPDATE pm_live.actions SET status='resolved',updated_at=now() WHERE project_id=$1 AND id=$2",[e.project_id,f.action_id]);
}
async function insert(c,e){
 // Lock is acquired BEFORE sequence allocation and held until commit. Every event writer uses this path.
 await c.query('SELECT pg_advisory_xact_lock($1)',[LOCK]);
 const columns=['event_uid','schema_version','project_id','activity_id','source','type','occurred_at','epic_id','story_id','execution_id','run_id','agent_id','invocation_id','output_id','chunk_index','functional','severity','work_package_id','session_id','correlation_id','parent_event_id','producer_sequence','message_id','content_type','language','completion_status','tool_call_id','artifact_id','artifact_version'];
 const values=columns.map(k=>k==='functional'?JSON.stringify(e[k]):e[k]);
 const {rows}=await c.query(`INSERT INTO pm_live.events(${columns.join(',')}) VALUES(${columns.map((_,i)=>'$'+(i+1)).join(',')}) ON CONFLICT DO NOTHING RETURNING id`,values);
 if(rows.length){await project(c,e,rows[0].id);return {id:rows[0].id,duplicate:false};}
 const old=await c.query('SELECT id,project_id,activity_id,type,functional FROM pm_live.events WHERE event_uid=$1 OR (output_id=$2 AND chunk_index=$3)',[e.event_uid,e.output_id,e.chunk_index]);
 const row=old.rows[0];
 // JSONB reorders object keys, including nested metrics and typed references.
 // Compare JSON values structurally; object identity is not a replay conflict.
 if(!row||row.project_id!==e.project_id||row.activity_id!==e.activity_id||row.type!==e.type||
    !require('node:util').isDeepStrictEqual(row.functional,JSON.parse(JSON.stringify(e.functional))))throw Error('Event identity conflict');
 return {id:row.id,duplicate:true};
}
async function ingest(pool,raw){return transaction(pool,c=>insert(c,validate(raw)));}
async function batch(pool,items){if(!Array.isArray(items)||items.length>100)throw Error('Use at most 100 events');const results=[];for(const item of items){try{results.push({event_uid:item?.event_uid,...await ingest(pool,item),status:'committed'});}catch{results.push({event_uid:typeof item?.event_uid==='string'?item.event_uid.slice(0,200):null,status:'rejected'});}}return results;}
function cursor(value,fallback='0'){const s=String(value??fallback);if(!/^\d{1,19}$/.test(s)||BigInt(s)>9223372036854775807n)throw Error('Invalid cursor');return s;}
async function events(pool,projectId,{after='0',limit=100}={}){return (await pool.query(`SELECT id,activity_id,type,occurred_at,epic_id,story_id,agent_id,functional FROM pm_live.events WHERE project_id=$1 AND id>$2 ORDER BY id LIMIT $3`,[projectId,cursor(after),Math.max(1,Math.min(100,Number(limit)||100))])).rows;}
// Enrich journal display names from recorded tracker snapshots without rewriting immutable events.
async function trackerSubjects(pool,projectId,rows){
 const ids=[...new Set(rows.filter(row=>/^openproject:\d+:/.test(row.activity_id)).map(row=>row.activity_id.split(':')[1]))];
 if(!ids.length)return rows;
 const labels=(await pool.query(`SELECT DISTINCT ON (split_part(activity_id,':',2)) split_part(activity_id,':',2) AS work_id,split_part(functional->>'summary',E'\\n',1) AS subject FROM pm_live.events WHERE project_id=$1 AND source='openproject' AND split_part(activity_id,':',2)=ANY($2::text[]) AND coalesce(functional->>'summary','')<>'' ORDER BY split_part(activity_id,':',2),id DESC`,[projectId,ids])).rows;
 const subjects=new Map(labels.map(row=>[row.work_id,row.subject]));return rows.map(row=>({...row,tracker_subject:subjects.get(row.activity_id.split(':')[1])||null}));
}
async function history(pool,projectId,{before='9223372036854775807',search='',state='',epic='',story='',category='',run='',limit=100}={}){
 const live=category==='execution';if(live)category='output';
 const relevance=live?`AND (status IN ('active','queued') OR preview<>'' OR metrics ? 'document_review' OR EXISTS(SELECT 1 FROM pm_live.actions a WHERE a.project_id=pm_live.activities.project_id AND a.activity_id=pm_live.activities.activity_id AND a.status NOT IN ('resolved','superseded')))`:'';
 const rows=(await pool.query(`SELECT * FROM pm_live.activities WHERE project_id=$1 ${relevance} AND revision<$2 AND ($3='' OR title ILIKE '%'||$3||'%' OR summary ILIKE '%'||$3||'%') AND ($4='' OR status=$4) AND ($5='' OR epic_id=$5) AND ($6='' OR story_id=$6) AND ($8='' OR EXISTS(SELECT 1 FROM pm_live.events e WHERE e.project_id=pm_live.activities.project_id AND e.activity_id=pm_live.activities.activity_id AND CASE $8 WHEN 'openproject' THEN e.type LIKE 'op.%' WHEN 'output' THEN e.type LIKE 'model.%' OR e.type LIKE 'file.%' OR e.type LIKE 'document.%' OR e.functional->'metrics' ? 'document_review' ELSE e.type NOT LIKE 'op.%' AND e.type NOT LIKE 'model.%' AND e.type NOT LIKE 'file.%' AND e.type NOT LIKE 'document.%' END)) AND ($9='' OR EXISTS(SELECT 1 FROM pm_live.events e WHERE e.project_id=pm_live.activities.project_id AND e.activity_id=pm_live.activities.activity_id AND e.run_id=$9)) ORDER BY revision DESC LIMIT $7`,[projectId,cursor(before),String(search).slice(0,200),state,epic,story,Math.min(100,Math.max(1,Number(limit)||100)),category,run])).rows;
 return {items:await trackerSubjects(pool,projectId,await retainedPreviews(pool,projectId,rows)),next:rows.length?String(rows.at(-1).revision):null};
}
async function retainedPreviews(pool,projectId,rows){
 const normalize=r=>r.agent_id==='groom'&&r.summary==='Structured generation completed; review the validated deliverable.'?{...r,summary:'Draft generation finished. Validation and publication are separate.'}:r;
 const ids=rows.filter(r=>r.activity_id.startsWith('model:')&&!r.preview&&r.agent_id==='groom').map(r=>r.activity_id);if(!ids.length)return rows.map(normalize);
 const saved=(await pool.query(`SELECT DISTINCT ON(e.activity_id) e.activity_id,k.content FROM pm_live.events e
  JOIN pm_planning.llm_calls c ON c.id::text=e.execution_id JOIN pm_planning.operations o ON o.id=c.operation_id
  JOIN pm_planning.llm_checkpoints k ON k.call_id=c.id WHERE e.project_id=$1 AND o.project_id=$1
  AND e.activity_id=ANY($2::text[]) AND c.role='groom' ORDER BY e.activity_id,e.id DESC`,[projectId,ids])).rows;
 const previews=new Map(saved.map(r=>[r.activity_id,safeText(require('./live-desk-grooming-preview.cjs').preview(r.content),65536)]));
 return rows.map(r=>normalize(previews.get(r.activity_id)?{...r,preview:previews.get(r.activity_id)}:r));
}
async function detail(pool,projectId,id){const rows=(await pool.query('SELECT * FROM pm_live.activities WHERE project_id=$1 AND activity_id=$2',[projectId,id])).rows;return (await trackerSubjects(pool,projectId,await retainedPreviews(pool,projectId,rows)))[0]||null;}
async function actions(pool,projectId){return (await pool.query("SELECT a.*,(SELECT c.id FROM pm_live.commands c WHERE c.project_id=a.project_id AND c.action_id=a.id AND c.status='failed' ORDER BY c.created_at DESC LIMIT 1) AS failed_command_id,EXISTS(SELECT 1 FROM pm_live.action_context x WHERE x.project_id=a.project_id AND x.action_id=a.id AND x.handler='native') AS can_retry,EXISTS(SELECT 1 FROM pm_live.action_context c WHERE c.project_id=a.project_id AND c.action_id=a.id) AS supported FROM pm_live.actions a WHERE project_id=$1 AND status NOT IN ('resolved','superseded') ORDER BY updated_at DESC LIMIT 200",[projectId])).rows;}
async function command(pool,projectId,body,actor){
 if(!body||!['answer','approve','reject','request_changes','retry','resolve','comment'].includes(body.kind)||!/^[-\w]{1,200}$/.test(body.id||''))throw Error('Invalid command');
 return transaction(pool,async c=>{
  await c.query('SELECT pg_advisory_xact_lock($1)',[LOCK]);
  const old=(await c.query('SELECT * FROM pm_live.commands WHERE project_id=$1 AND id=$2',[projectId,body.id])).rows[0];
  if(old){if(old.action_id!==body.action_id||old.kind!==body.kind||old.expected_revision!==String(body.expected_revision)||old.payload.response!==safeText(body.response,8000))throw Error('Command identity conflict');return old;}
  const a=(await c.query('SELECT * FROM pm_live.actions WHERE project_id=$1 AND id=$2 FOR UPDATE',[projectId,body.action_id])).rows[0];
  if(!a||a.status!=='open'||String(a.revision)!==String(body.expected_revision))throw Error('Decision changed. Reload before responding.');
  if(body.kind==='retry')await require('./task-retry-guard.cjs').check(c,projectId,a.id);
  if(body.kind==='comment'){
   const response=safeText(body.response,8000);if(!response.trim())throw Error('Add a comment');
   const row=(await c.query("INSERT INTO pm_live.commands(project_id,id,action_id,expected_revision,actor,kind,payload,status,outcome) VALUES($1,$2,$3,$4,$5,'comment',$6,'completed',$7) RETURNING *",[projectId,body.id,a.id,a.revision,actor,{response},{summary:'Comment saved. The decision remains open.'}])).rows[0];
   await c.query("UPDATE pm_live.actions SET context=left(context,2000)||E'\\nComment: '||$3,updated_at=now() WHERE project_id=$1 AND id=$2",[projectId,a.id,response]);
   await insert(c,validate({event_uid:'decision-comment:'+body.id,project_id:projectId,activity_id:a.activity_id,parent_event_id:String(a.revision),source:'comments',type:'feedback.commented',payload:{text:response,summary:'A comment was added to this decision.'}}));
   return row;
  }
  if(!(await c.query('SELECT 1 FROM pm_live.action_context WHERE project_id=$1 AND action_id=$2',[projectId,a.id])).rowCount)throw Error('The originating workflow must register a continuation before this decision can be submitted');
  if(a.kind==='approval'&&!['approve','reject','request_changes','comment'].includes(body.kind))throw Error('Review decision required');
  if(a.kind==='clarification'&&!['answer','comment'].includes(body.kind))throw Error('Answer required');
  if(body.kind!=='approve'&&!safeText(body.response).trim())throw Error('Add a response');
  if(a.artifact_id&&body.kind==='approve'){
   const latest=(await c.query('SELECT max(version) AS version FROM pm_live.artifacts WHERE project_id=$1 AND id=$2',[projectId,a.artifact_id])).rows[0];
   if(latest?.version!==a.artifact_version)throw Error('This version has changed. Review the latest version.');
  }
  const row=(await c.query(`INSERT INTO pm_live.commands(project_id,id,action_id,expected_revision,actor,kind,payload) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING *`,[projectId,body.id,a.id,a.revision,actor,body.kind,{response:safeText(body.response,8000),artifact_id:a.artifact_id,artifact_version:a.artifact_version}])).rows[0];
  await c.query("UPDATE pm_live.actions SET status='submitted',response=$3,updated_at=now() WHERE project_id=$1 AND id=$2",[projectId,a.id,safeText(body.response,8000)]);
  return row;
 });
}
async function saveArtifact(pool,projectId,body,actor){
 if(typeof body.content!=='string'||Buffer.byteLength(body.content)>1048576||!/^[-\w:.]{1,200}$/.test(body.id||''))throw Error('Invalid artifact');
 const content=safeText(body.content,1048576);
 return transaction(pool,async c=>{
  await c.query('SELECT pg_advisory_xact_lock($1)',[LOCK]);
  const previous=(await c.query('SELECT max(version) AS version FROM pm_live.artifacts WHERE project_id=$1 AND id=$2',[projectId,body.id])).rows[0].version||0;
  if(body.parent_version!==previous)throw Error('Artifact changed');
  const version=previous+1;
  await c.query(`INSERT INTO pm_live.artifacts(project_id,id,version,parent_version,content_hash,content,content_kind,activity_id,run_id,invocation_id,author) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,[projectId,body.id,version,previous||null,hash(content),content,body.content_kind==='code'?'code':'markdown',body.activity_id,body.run_id||null,body.invocation_id||null,actor]);
  await c.query("UPDATE pm_live.actions SET status='superseded',updated_at=now() WHERE project_id=$1 AND artifact_id=$2 AND status IN ('open','submitted')",[projectId,body.id]);
  await insert(c,validate({event_uid:`artifact:${projectId}:${body.id}:${version}`,project_id:projectId,activity_id:body.activity_id,source:'artifact-store',type:'artifact.version',payload:{artifact_id:body.id,artifact_version:version,summary:'Draft version saved; publication and approval remain separate.'}}));
  return {id:body.id,version,content_hash:hash(content)};
 });
}
async function artifact(pool,projectId,id,version){
 const row=(await pool.query(`SELECT id,version,parent_version,content_hash,left(content,65536) AS preview,length(content) AS characters,content_kind,author,publication_state,created_at,CASE WHEN EXISTS(SELECT 1 FROM pm_live.artifact_approvals ap WHERE ap.project_id=pm_live.artifacts.project_id AND ap.id=pm_live.artifacts.id AND ap.version=pm_live.artifacts.version AND ap.decision='approved') THEN 'approved' ELSE 'unapproved' END AS approval_state FROM pm_live.artifacts WHERE project_id=$1 AND id=$2 AND version=$3`,[projectId,id,version])).rows[0]||null;
 if(row){row.publications=(await pool.query('SELECT outline_id,label,outline_revision,confirmed_at FROM pm_live.artifact_publications WHERE project_id=$1 AND id=$2 AND version=$3',[projectId,id,version])).rows;if(row.publications.length)row.publication_state='published';}return row;
}

async function rebuild(pool,projectId){return transaction(pool,async c=>{await c.query('SELECT pg_advisory_xact_lock($1)',[LOCK]);await c.query('DELETE FROM pm_live.activities WHERE project_id=$1',[projectId]);const rows=(await c.query('SELECT * FROM pm_live.events WHERE project_id=$1 ORDER BY id',[projectId])).rows;for(const e of rows)await project(c,e,e.id);return rows.length;});}
module.exports={appendCommitted:insert,ingest,batch,events,history,detail,actions,command,saveArtifact,artifact,rebuild,transaction,LOCK,cursor};
