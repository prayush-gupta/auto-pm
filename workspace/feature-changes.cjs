'use strict';
const {randomUUID}=require('node:crypto');
const {hash}=require('./planning-modes.cjs');
const {transaction}=require('./iam/transaction.cjs');
const unique=a=>[...new Set(a.filter(Boolean).map(String))];
const values=o=>Object.values(o||{});
function check(ok,message='Refresh the request and review the current scope.'){
 if(!ok)throw Object.assign(Error(message),{status:409});
}
function text(s){
 check(typeof s==='string'&&s.trim()&&s.length<=1800&&!s.includes('\0'),'Enter up to 1,800 characters.');
 return s.trim();
}
function inventory(c,rows=[],runs=[],sources=[]){
 const foundation=c.foundationExecution||{},map=new Map(),approvals=c.approvals||{};
 function add(s){
  const id=String(s.id);
  if(!id||id==='undefined')return;
  const prior=map.get(id)||{};
  map.set(id,{...prior,...s,id,aliases:unique([...(prior.aliases||[]),s.local]),title:s.title||prior.title||id,epic:s.epic||prior.epic,
   approved:Boolean(prior.approved||s.approved),revision:hash([prior.revision,s]),
   ...Object.fromEntries(['requirements','documents','dependencies','tasks'].map(k=>[k,unique([...(prior[k]||[]),...(s[k]||[])])]))});
 }
 for(const row of rows)add(row);
 function plan(s,run={}){
  const id=s.receipt?.trackerId||run.bindings?.[s.id]||s.id;
  add({id,local:s.id,title:s.title,scope:s.outcome||s.scope,epic:s.epicId||run.epic,requirements:s.requirementIds,
   documents:(s.references||[]).map(r=>run.documents?.[r.sectionId]||r.sectionId),dependencies:s.dependencies,
   tasks:values(s.tasks).map(t=>t.title||t.id||t),revision:s.revision||run.revision,run:run.id,
   approved:!!run.approval||!!foundation.approvals?.[s.id]});
 }
 for(const run of runs)for(const s of run.stories||[])plan(s,run);
 for(const s of foundation.nodes||[])if(s.executable!==false)plan(s);
 for(const [id,b] of Object.entries(c.bootstrap?.workPackages||{}))if(!b.isEpic&&!b.invalidatedAt)add({id,title:b.title,local:b.localId});
 const doc=c.documentation,key='pm/work-breakdown.json';
 const versions=doc?.artifacts?.[key];
 const work=versions?.[doc.approved?.[key]-1]?.data||versions?.at(-1)?.data;
 for(const story of work?.stories||[]){
  const epic=work.epics?.find(e=>e.id===story.epic_id);
  add({id:c.items?.[story.id]?.id||story.id,local:story.id,title:story.title,scope:story.scope||story.outcome,
   epic:epic?.title||story.epic_id,approved:!!doc.approved?.[key],documents:[key],
   requirements:story.traces_to||epic?.feature_ids,dependencies:story.depends_on,
   tasks:(work.tasks||[]).filter(t=>t.story_id===story.id).map(t=>t.title||t.id)});
 }
 for(const item of values(c.items))if(item.id&&(!item.type||item.type===6||String(item.type).toLowerCase()==='user story'||item.type===c.openProject?.types?.story))
  add({id:item.id,title:item.title||item.subject,tasks:values(item.tasks).map(t=>t.title||t.subject||t.id),revision:[item.revision,item.lockVersion,item.acceptance_criteria]});
 for(const job of values(c.jobs)){
  const id=String(approvals[job.gate1]?.wp||job.job?.work_package?.id||'');
  if(id&&!map.has(id))add({id,title:job.job?.work_package?.subject});
  const qa=job.integration?.qa;
  for(const f of qa?.assessment?.findings||[])sources.push({key:'qa:'+hash([id,qa.head,f.requirement,f.explanation]),label:f.explanation,
   text:f.correction,ids:[id],defect:f.kind==='defect',requirement:f.requirement});
 }
 for(const s of map.values()){
  const matches=x=>String(x?.wp)===s.id;
  const jobs=values(c.jobs).filter(j=>matches(approvals[j.gate1])||String(j.job?.work_package?.id)===s.id);
  const merge=[...values(c.merges),c.merge].find(matches),gate=approvals[merge?.gate];
  const integration=foundation.nodes?.find(n=>String(n.receipt?.trackerId)===s.id)?.integration;
  const done=integration?.accepted&&integration.qa&&integration.approval||
   merge&&gate?.status==='approved'&&gate.head_sha===merge.sha&&gate.evidence?.stage_one_report_id&&gate.evidence?.blind_report_id&&gate.evidence?.test_output_id;
  s.prs=merge||done?[]:unique(jobs.flatMap(j=>{
   const i=j.integration;
   return i?.qa?.providerMerged||i?.receipt?.closed?[]:[i?.qa?.prId||i?.receipt?.prId];
  }));
  const active=jobs.some(j=>!['failed','cancelled','dispatch_failed','completed','succeeded'].includes(j.state));
  const gates=values(approvals).filter(matches);
  s.approved ||= gates.some(a=>a.status==='approved');
  s.status=done?'completed':merge?'uncertain':active||s.prs.length?'active':jobs.length?'uncertain':'awaiting';
  s.revision=hash([s.revision,merge,integration,gates,jobs.map(j=>[j.idempotency_key,j.state,j.integration?.receipt,j.integration?.qa?.head])]);
 }
 return [...map.values()].sort((a,b)=>a.id.localeCompare(b.id));
}
function assess(snapshot,input){
 const {stories,sources,draft}=snapshot,source=sources.find(x=>x.key===input.source);
 const words=input.request.toLowerCase().match(/[\p{L}\d-]{3,}/gu)||[];
 const selected=input.ids??stories.filter(s=>source?.ids.includes(s.id)||(!source?.ids.length&&words.some(w=>
  !/^(the|and|for|add|with|from|this|that|support|would|like|please|change|should)$/.test(w)&&
  [s.title,s.scope,s.epic,...s.requirements,...s.documents,...s.tasks].join(' ').toLowerCase().includes(w)))).map(s=>s.id);
 check(Array.isArray(selected));
 // Publication can replace a planning key with a tracker ID. Accept only
 // an unambiguous mapping inside this Feature, never a title-based fallback.
 const resolved=new Set(),missing=[];
 for(const id of selected){
  const exact=stories.find(s=>s.id===id);
  const matches=exact?[exact]:stories.filter(s=>s.aliases?.includes(id));
  if(matches.length===1)resolved.add(matches[0]);else missing.push(id);
 }
 const affected=stories.filter(s=>resolved.has(s));
 const count=k=>affected.filter(s=>s.status===k).length;
 const active=count('active'),completed=count('completed'),awaiting=count('awaiting'),uncertain=count('uncertain')+missing.length;
 const recommendation=input.defect?'Use QA defect remediation for the approved requirement.':
  active?'Wait for active development to finish. Changing scope now risks rework on current branches and pull requests.'+(completed?' Plan additions to delivered scope in a new Feature.':''):
  uncertain?'Verify delivery evidence before deciding. Completion is uncertain.':
  completed?'Create a new Feature for additional functionality. Keep delivered work intact.':
  awaiting?affected.some(s=>s.approved)?'Proceed and reassess affected approvals before development.':'Proceed with the change and re-groom affected stories.':
  draft?'Edit draft requirements directly.':'No matching stories confirmed. Check scope before proceeding.';
 return {affected,missing,active,completed,awaiting,uncertain,prs:unique(affected.flatMap(s=>s.prs)).length,recommendation,
  documents:unique([...affected.flatMap(s=>s.documents),...(input.documents||[])]),draft,baseline:snapshot.baseline};
}
async function load(db,feature,write){
 const q=async sql=>(await db.query(sql,[feature])).rows;
 const [p]=await q('SELECT content,state FROM pm_workspace.features WHERE id=$1'+(write?' FOR UPDATE':''));
 check(p&&!p.content.archived,'Feature unavailable.');
 const rows=await q(`SELECT coalesce(s.tracker_wp_id::text,s.story_key) id,s.story_key local,e.epic_key epic,e.id AS "epicId",
  i.proposed_title title,i.proposed_statement scope,i.source_doc_ids documents,EXISTS(SELECT 1 FROM pm_planning.story_approvals a WHERE a.plan_id=i.plan_id AND a.story_id=s.id) approved,
  ARRAY(SELECT coalesce(dep.tracker_wp_id::text,dep.story_key) FROM pm_planning.story_plan_dependencies d
   JOIN pm_planning.stories dep ON dep.id=d.depends_on_story_id AND dep.project_id=s.project_id
   WHERE d.plan_id=i.plan_id AND d.story_id=s.id ORDER BY dep.story_key) dependencies,
  jsonb_build_array(i.plan_id,s.tracker_lock_version,e.dev_plan_hash) revision
  FROM pm_planning.stories s JOIN pm_planning.epics e ON e.id=s.epic_id AND e.project_id=s.project_id
  LEFT JOIN LATERAL (SELECT t.*,l.status FROM pm_planning.story_plan_items t JOIN pm_planning.story_plans l ON l.id=t.plan_id
   WHERE t.project_id=s.project_id AND t.story_id=s.id AND l.status<>'superseded' ORDER BY l.version DESC LIMIT 1)i ON true
  WHERE s.project_id=$1 AND s.state NOT IN ('cancelled','superseded')`);
 const runs=await q(`WITH current_plan AS (
  SELECT id FROM pm_proposal.runs WHERE project=$1 AND stage='consolidation'
   AND NOT(snapshot ? 'foundationReset') ORDER BY created_at DESC,id DESC LIMIT 1
 ) SELECT r.id,r.revision,r.approval IS NOT NULL approval,r.snapshot#>>'{epic,id}' epic,
  coalesce(r.output->'stories',r.output->'masterStories') stories,
  (SELECT jsonb_object_agg(local_id,tracker_id::text) FROM pm_proposal.receipts WHERE run=r.id) bindings,
  (SELECT jsonb_object_agg(sec->>'sectionId',sec->>'sourceId') FROM jsonb_array_elements(r.snapshot->'sections') sec WHERE sec->>'sectionId' IS NOT NULL) documents
  FROM pm_proposal.runs r WHERE project=$1 AND NOT(snapshot ? 'foundationReset') AND state='complete'
  AND (id=(SELECT id FROM current_plan)
   OR parent=(SELECT id FROM current_plan))
  ORDER BY created_at,id`);
 const sources=await q(`SELECT 'answer:'||a.id AS key,q.question label,coalesce(a.content->>'response',a.content->>'answer',a.content->>'text',q.requirement) AS text,
  ARRAY(SELECT story_id::text FROM pm_planning.blocker_story_links WHERE project_id=q.project_id AND (question_id=q.id OR answer_id=a.id) AND state<>'dismissed' ORDER BY story_id) ids
  FROM pm_planning.blocker_questions q JOIN pm_planning.blocker_answers a ON a.question_id=q.id
  WHERE q.project_id=$1 AND a.state='approved'`);
 for(const d of await require('./recon-store.cjs').listReconFollowups(db,feature)){
  const facts=[d.evidence.a,d.evidence.b].filter(Boolean);
  sources.push({key:'review:'+d.id,label:d.evidence.reason||d.rationale,text:d.rationale,
   ids:unique([...(d.evidence.affectedWorkPackages||[]),...facts.filter(f=>f.sourceType==='story').map(f=>f.sourceId)]),
   documents:unique(facts.filter(f=>['doc','spec','approved_doc'].includes(f.sourceType)).map(f=>f.sourceId))});
 }
 const c=p.content,stories=inventory(c,rows,runs,sources);
 const byId=new Map(stories.map(s=>[s.id,s]));
 for(const task of await q(`SELECT DISTINCT story_id,work_package_id FROM pm_live.activities
   WHERE project_id=$1 AND story_id IS NOT NULL AND work_package_id IS NOT NULL
   AND work_package_id<>story_id ORDER BY story_id,work_package_id`)){
  const s=byId.get(task.story_id);
  if(s)s.tasks=unique([...s.tasks,'#'+task.work_package_id]);
 }
 for(const answer of await q(`SELECT id,status,result_ref->>'story_id' AS story_id FROM pm_planning.operations
   WHERE project_id=$1 AND kind IN ('blocker_answer_revision_request','blocker_answer_revision')
   AND result_ref ? 'story_id' ORDER BY created_at,id`)){
  const s=byId.get(answer.story_id);
  if(s)s.answerRevision={id:answer.id,status:answer.status};
 }
 const draft=!c.finalized&&['intake','draft','chat'].includes(p.state)&&!stories.length;
 return {stories,sources,draft,baseline:hash([c.draft,c.finalized,values(c.pages).map(d=>[d.id,d.revision,d.updatedAt]),c.documentation?.approved])};
}
function route(impact,defect){
 const actions=[];
 if(impact.documents.length||!impact.affected.length)actions.push('Review requirements and documentation revisions');
 if(impact.awaiting)actions.push('Revise the development plan, re-groom and reassess affected approvals');
 if(impact.active||impact.uncertain)actions.push('Review execution and PR corrections. Authorize any intervention separately');
 if(impact.completed&&!defect)actions.push('Plan linked follow-up stories for delivered scope');
 if(impact.affected.length||defect)actions.push(defect?'Investigate and remediate through QA':'Verify revised scope through QA');
 return actions;
}
// These are review items for the existing workflows. A planning decision
// conveys no authority to publish a tracker item, stop a job or merge code.
function handoffs(id,impact,defect){
 const links=[];
 const add=(workflow,targets)=>links.push({id:id+'/'+workflow,workflow,targets});
 if(impact.documents.length||!impact.affected.length)add('documentation',impact.documents);
 for(const [status,workflow] of [['awaiting','re-groom'],['active','intervention'],['uncertain','verify'],['completed',defect?'remediation':'follow-up']]){
  const targets=impact.affected.filter(s=>s.status===status).map(s=>s.id);
  if(targets.length)add(workflow,targets);
 }
 if(impact.affected.length||defect)add('qa',impact.affected.map(s=>s.id));
 return links;
}
function view(row,snapshot){
 const item={...row.data,id:row.id,version:row.version};
 if(item.status==='Deferred'){
  item.latest=assess(snapshot,item);
  item.ready=!item.latest.missing.length&&item.latest.completed>0&&item.latest.completed===item.latest.affected.length;
 }
 return item;
}
async function inbox(pool,feature){
 return transaction(pool,async db=>{
  const {rows}=await db.query("SELECT id,data,version FROM iam.feature_changes WHERE feature=$1 AND data->>'status' IN ('Approved','Deferred') ORDER BY updated DESC",[feature]);
  const snapshot=rows.some(r=>r.data.status==='Deferred')?await load(db,feature,false):null;
  return {items:rows.map(row=>{
   const r=view(row,snapshot);
   return {id:r.id,ids:r.ids,epics:unique(r.impact.affected.map(s=>s.epicId)),handoffs:r.handoffs,ready:r.ready,status:r.status,proposal:r.status==='Approved'?r.proposal:undefined};
  })};
 });
}
async function handle(pool,feature,actor,body){
 return transaction(pool,async db=>{
  const snapshot=await load(db,feature,!!body);
  const list=async()=>({stories:snapshot.stories,sources:snapshot.sources,items:
   (await db.query('SELECT * FROM iam.feature_changes WHERE feature=$1 ORDER BY updated DESC',[feature])).rows.map(r=>view(r,snapshot))});
  if(!body)return list();
  const {action,id}=body;
  check(typeof id==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id));
  const [row]=(await db.query('SELECT * FROM iam.feature_changes WHERE feature=$1 AND id=$2 FOR UPDATE',[feature,id])).rows;
  const before=row?.data,version=(row?.version||0)+1;
  const digest=hash({actor,body});
  if(before?.receipt===digest)return list();
  const data={...before,receipt:digest};
  if(action==='submit'||action==='edit'){
   if(action==='submit'){
    check(!row);
    const evidence=snapshot.sources.find(s=>s.key===body.source);
    check(!body.source||evidence);
    if(evidence){
     if((await db.query('SELECT 1 FROM iam.feature_changes WHERE feature=$1 AND source=$2',[feature,evidence.key])).rowCount)return list();
     data.source=evidence.key;data.evidence=evidence;
    }
   }else check(row&&row.version===body.version&&['Awaiting decision','Deferred','Proposal'].includes(data.status));
   data.request=text(body.request);
   data.defect=body.defect===true||(body.defect===undefined&&data.evidence?.defect===true);
   data.documents=body.documents===undefined?data.evidence?.documents||[]:unique(String(body.documents).slice(0,1000).split(',').map(s=>s.trim()));
   check(body.ids===undefined||Array.isArray(body.ids)&&body.ids.every(x=>typeof x==='string'));
   data.ids=body.ids;
   data.impact=assess(snapshot,data);
   check(!data.impact.missing.length);
   data.ids=data.impact.affected.map(s=>s.id);
   data.status='Awaiting decision';delete data.notice;delete data.actions;
   delete data.proposal;
  }else{
   check(row&&row.version===body.version);
   if(action==='complete'){
    check(data.status==='Approved');
    data.outcome=text(body.outcome);data.status='Completed';
   }else{
    check(['Awaiting decision','Deferred','Proposal'].includes(data.status));
    const now=assess(snapshot,data);
    delete data.notice;
    if(action==='cancel')data.status='Cancelled';
    else if(hash(now)!==hash(data.impact)){
     data.status='Awaiting decision';data.impact=now;data.ids=[...now.affected.map(s=>s.id),...now.missing];data.notice='Work changed. Review the refreshed assessment before deciding.';
     delete data.proposal;delete data.actions;
    }else{
     check(!now.missing.length,'Some stories are no longer available. Edit the affected scope.');
     delete data.notice;
     if(action==='wait'){
      check(now.affected.length>now.completed);
      data.status='Deferred';
     }else if(action==='proceed'){
      data.status='Proposal';data.proposal=data.request;data.actions=route(now,data.defect);
     }else{
      check(action==='approve'&&data.status==='Proposal');
      data.proposal=text(body.proposal);data.status='Approved';
      data.handoffs=handoffs(id,now,data.defect);
     }
    }
   }
  }
  data.history=[...(before?.history||[]),{actor,action:data.notice&&action!=='edit'?'refreshed':action,at:new Date(),status:data.status,version}];
  await db.query(`INSERT INTO iam.feature_changes(feature,id,version,source,data) VALUES($1,$2,$3,$4,$5)
   ON CONFLICT(feature,id) DO UPDATE SET data=excluded.data,version=excluded.version,updated=now()`,[feature,id,version,data.source,data]);
  const op=randomUUID();
  await db.query(`INSERT INTO pm_planning.operations(id,project_id,kind,idempotency_key,request_hash,status,max_attempts,result_ref,finished_at)
   VALUES($1,$2,'feature_change',$3,$4,'succeeded',1,$5,now())`,[op,feature,'change:'+feature+':'+id+':'+version,digest,{id,version,status:data.status}]);
  await db.query(`INSERT INTO pm_planning.audit_log(project_id,operation_id,actor_kind,actor_id,action,entity_type,entity_id,after)
   VALUES($1,$2,'user',$3,$4,'feature_change',$5,$6)`,[feature,op,actor,data.history.at(-1).action,id,{...data,history:undefined}]);
  if((action==='approve'&&data.status==='Approved')||data.status==='Completed')
   await db.query('INSERT INTO pm_workspace.events(project,actor,action,detail) VALUES($1,$2,$3,$4)',
    [feature,actor,data.status+' Feature change',{requestId:id,stories:data.ids,actions:data.actions,handoffs:data.handoffs,outcome:data.outcome}]);
  return list();
 });
}
module.exports={inventory,assess,view,handle,inbox};
