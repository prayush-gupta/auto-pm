'use strict';
const {catalog}=require('./research-origins.cjs');
const {investigate,interrupt}=require('./chat-research.cjs');
const {transaction}=require('./iam/transaction.cjs');
const {containsCredential}=require('./guidance-reference.cjs');
const {eligibility}=require('./evidence-library.cjs');
function assert(value,message='Research unavailable for this scope.',status=403){
 if(!value)throw Object.assign(Error(message),{status});
}
const permissions={approve:'approval.decide',publish:'artifacts.publish',document:'approval.decide',
 story:'plans.edit',epic:'plans.edit',blocker:'clarification.functional.answer'};
async function handle({control,db,project,actor,featureId,auth,blockers,method,body={},check}){
 const parent=!featureId;
 assert(body&&typeof body==='object'&&!Array.isArray(body));
 assert(actor&&check&&await check('content.view'));
 const p=parent?{...project,content:{},state:'project'}:
  (await db.query('SELECT * FROM pm_workspace.features WHERE id=$1',[featureId])).rows[0];
 const projectId=parent?project.id:p?.parent_project_id;
 if(parent&&auth?.manager.projectResearch)auth={...auth,manager:auth.manager.projectResearch(projectId)};
 assert(projectId&&!p.content.archived);
 const owner=(await control.query('SELECT id,guidance,(SELECT guidance FROM pm_workspace.workspace_guidance WHERE workspace_id=$2) AS defaults FROM pm_workspace.projects WHERE id=$1 AND workspace_id=$2 AND archived_at IS NULL',[projectId,p.workspace_id])).rows[0];
 assert(owner);
 p.guidance=owner.guidance;
 p.workspaceGuidance=owner.defaults;
 const scope=[actor,projectId,featureId||null];
 const filter='actor=$1 AND project_id=$2 AND feature_id IS NOT DISTINCT FROM $3';
 const action=body.action;
 if(method!=='GET'){
  assert(method==='POST'&&typeof action==='string');
  assert(await check(Object.hasOwn(permissions,action)?permissions[action]:'requirements.edit'));
 }
 const origins=await catalog(db,p,parent);
 const shared=await control.query(`SELECT id,job->'sharedReport' AS report FROM iam.context_research
  WHERE project_id=$1 AND feature_id IS NULL AND job ? 'sharedReport'`,[projectId]);
 for(const {id,report} of shared.rows){
  const source={key:'project-research/'+id,label:'Project research / '+report.objective,kind:'general',
   revision:report.revision,text:report.text.slice(0,1600),truncated:report.text.length>1600,
   suggestion:'Review this approved Project research against current evidence.'};
  Object.defineProperty(source,'fullText',{value:report.text});
  origins.push(source);
 }
 if(action==='preview'){
  const current=origins.find(o=>o.key===body.origin);
  assert(current&&current.revision===body.revision,'Refresh the changed revision.',409);
  return {text:current.fullText};
 }
 const byKey=key=>origins.find(o=>o.key===key);
 const rights={};
 const required=method==='GET'?Object.keys(permissions):action==='reconcile'?['document','epic','story','blocker']:[action];
 for(const name of required)if(Object.hasOwn(permissions,name))rights[name]=!parent&&Boolean(await check(permissions[name]));
 rights.document=rights.document&&await check('documents.edit');
 if(method==='GET'){
  rights.research=await check('requirements.edit');
  rights.shareProject=parent&&await check('projects.create');
  rights.feature=!parent&&await check('documents.edit');
  rights.project=!parent&&await check('projects.create');
 }
 const policy=parent?(await require('./research-ledger.cjs').policy(control,{projectId})).current:
  await auth.manager.research(featureId,auth.authorize);
 if(parent&&!auth)policy.available=policy.available.split(',').includes('local')?'local':'';
 const history=async()=> (await control.query('SELECT job,version FROM iam.context_research WHERE '+filter+' ORDER BY updated_at DESC',scope)).rows;
 if(method==='GET'){
  const answers=parent?[]:(await db.query(`SELECT a.id,a.state FROM pm_planning.blocker_answers a
   JOIN pm_planning.blocker_questions q ON q.id=a.question_id WHERE q.project_id=$1`,[p.id])).rows;
  const jobs=(await history()).map(({job,version})=>{
   const current=byKey(job.origin.key);
   const stale=job.origin.revision!==current?.revision||job.selected.some(s=>byKey(s.key)?.revision!==s.revision);
   const retired=job.reports.at(-1)?.mapping&&Object.values(job.reports.at(-1).mapping)
    .some(id=>eligibility(p.content.researchJournal?.evidence?.find(r=>r.evidence_id===id)));
   if(!current||retired||job.selected.some(s=>!byKey(s.key)))return {id:job.id,status:'unavailable',objective:'Source unavailable',origin:{key:job.origin.key},stale:true,version};
   const {journal,...publicJob}=job;
   return {...publicJob,version,stale,answerState:answers.find(a=>a.id===job.change?.result?.id)?.state,sources:journal.evidence.filter(r=>!eligibility(r)).map(({url,title,evidence_id})=>({url,title,evidence_id}))};
  });
  const connections=parent&&!auth?[]:(await auth.manager.list({featureId},auth.authorize)).connections
   .filter(c=>c.status==='verified'&&(c.providerId.startsWith('research.')||c.providerId==='docs.outline'))
   .map(({connectionId,label,providerId})=>({connectionId,label,providerId}));
  return {origins,jobs,policy,rights,connections,projectId};
 }
 const planning=action==='plan';
 const existing=planning?null:(await control.query('SELECT version,job FROM iam.context_research WHERE '+filter+' AND id=$4',[...scope,body.id])).rows[0];
 assert(planning||existing);
 let version=existing?.version;
 let job=existing?.job;
 if(action==='interrupt')return {requested:interrupt(p.id+'/'+job.id,job.id)};
 assert(action==='reconcile'||job?.change?.state!=='submitting','Change pending reconciliation. Check the destination before retrying.',409);
 assert(planning||version===body.version,'Research changed. Reopen the investigation.',409);
 const origin=byKey(planning?body.origin:job.origin.key);
 assert(origin||['cancel','poll'].includes(action));
 if(planning&&body.originRevision!==undefined)assert(origin.revision===body.originRevision,'Question changed. Refresh the selected revision.',409);
 const selected=planning?(body.selected||[]):job.selected.map(s=>s.key);
 assert(Array.isArray(selected)&&selected.length<=4&&selected.every(key=>typeof key==='string'));
 const included=selected.map(byKey);
 if(!['poll','cancel','reject','reconcile'].includes(action)){
  assert(included.every(Boolean)&&(!job||included.every((o,i)=>o.revision===job.selected[i].revision)),
   'Selected knowledge changed. Review a new investigation.',409);
 }
 const localContext=included.filter(Boolean).map(o=>({title:o.label,excerpt:o.text,revision:o.revision}));
 const save=async()=>{
  if(!job){
   job=p.content.investigations.at(-1);
   job.origin={key:origin.key,label:origin.label,kind:origin.kind,revision:origin.revision};
   job.selected=included.map(({key,revision})=>({key,revision}));
   job.model=job.provider==='research.gemini'?'deep-research-preview-04-2026':
    policy.researchModel||require('./model-bindings.cjs').selected(p.content.settings,'webResearch').model;
   job.decisions=[];
   job.linked=body.linked===true;
   job.parent=body.parent&&(await history()).find(r=>r.job.id===body.parent)?.job.id;
   await control.query('INSERT INTO iam.context_research(actor,project_id,feature_id,id,job) VALUES($1,$2,$3,$4,$5)',[...scope,job.id,job]);
   version=1;
  }else{
   const updated=await control.query('UPDATE iam.context_research SET job=$5,version=version+1,updated_at=now() WHERE '+filter+' AND id=$4 AND version=$6 RETURNING version',[...scope,job.id,job,version]);
   assert(updated.rowCount,'Research changed. Reload before continuing.',409);
   version=updated.rows[0].version;
  }
 };
 const receipt=()=>({id:job.id,version,status:job.status});
 if(action==='reconcile'){
  const change=job.change;
  assert(!parent&&change?.state==='submitting'&&rights[change.action]);
  let result;
  if(change.action==='document'){
   const proposal=Object.values(p.content.documentation?.proposals||{}).find(r=>r.sourceOperation===job.id&&r.status==='accepted');
   if(proposal)result={id:proposal.id,version:proposal.base+1};
  }else if(change.action==='blocker'){
   const reference='Research '+job.id+' / '+change.citations.map(id=>'['+id+']').join(' ');
   result=(await db.query(`SELECT a.id,a.version,a.question_id AS question FROM pm_planning.blocker_answers a
    JOIN pm_planning.blocker_questions q ON q.id=a.question_id
    WHERE q.project_id=$1 AND q.id=$2 AND a.content->'evidence'->>0=$3 AND a.actor=$4`,[p.id,origin.question,reference,actor])).rows[0];
  }else{
   const event=(await db.query(`SELECT detail FROM pm_workspace.events WHERE project=$1 AND action='Reviewed research change'
    AND detail->>'research'=$2`,[p.id,job.id])).rows[0];
   if(event)result={id:event.detail.item,revision:event.detail.revision};
  }
  assert(result,'No confirmed receipt. Check the destination before starting another proposal.',409);
  job.change={...change,state:change.action==='blocker'?'proposed':'accepted',result};
  job.decisions.push({...change,state:'reconciled'});await save();return receipt();
 }
 if(action==='shareProject'){
  const last=job.reports.at(-1);
  assert(parent&&await check('projects.create')&&job.status==='complete'&&last?.ids.length&&!job.sharedReport);
  assert(body.confirmed===true&&last.revision===body.report&&origin.revision===job.origin.revision,'Review the current report and source revision.',409);
  const decision=String(body.decision||'').trim();
  assert((!last.conflict||decision)&&decision.length<=500&&!containsCredential(decision),'Review the conflicting evidence.',422);
  assert(last.ids.every(id=>!eligibility(job.journal.evidence.find(e=>e.evidence_id===id))));
  const text=last.text+(decision?'\n\nHuman decision\n'+decision:'');
  assert(!containsCredential(text),'Remove private material before sharing.',422);
  job.sharedReport={objective:job.objective,text,revision:require('./planning-modes.cjs').hash([last.revision,text])};
  job.decisions.push({action,actor,at:Date.now(),report:last.revision,decision});
  await save();return receipt();
 }
 if(action==='link'||action==='reference'){
  job.linked=action==='link';job.decisions.push({action,actor,at:Date.now()});await save();return receipt();
 }
 if(['document','story','epic','blocker','reject'].includes(action)){
  const last=job.reports.at(-1);
  assert(!parent&&last?.approved&&job.status==='complete'&&!job.change);
  const mapped=Object.values(last.mapping);
  const retained=await require('./research.cjs').retainedResearch(db,p,job.objective);
  assert(!retained.status.includes('unavailable')&&job.retainedKey===require('./research.cjs').retainedKey({
   sources:[...retained.sources,...localContext]}),'Review current retained knowledge before applying.',409);
  assert(mapped.length&&mapped.every(id=>!eligibility(p.content.researchJournal?.evidence?.find(r=>r.evidence_id===id))));
  const text=String(body.text||'').trim();
  assert(text&&text.length<=1800&&!containsCredential(text),'Review the proposed text.',422);
  assert(body.reviewedRevision===origin.revision,'Review the latest revision first.',409);
  assert((text.match(/\bEV-\d+\b/g)||[]).every(id=>mapped.includes(id)),'Use the approved evidence identifiers.',422);
  const decision={action,actor,at:Date.now(),text,revision:origin.revision,report:last.revision,citations:mapped};
  if(action!=='reject'){
   assert(origin.editable&&body.confirmed===true&&rights[action]);
   assert(action==='document'&&origin.artifact||['story','epic'].includes(action)&&origin.kind===action||action==='blocker'&&origin.question);
   job.change={...decision,state:'submitting'};await save();
   const reference='Research '+job.id+' / '+mapped.map(id=>'['+id+']').join(' ');
   let result;
   if(action==='document'){
    result=await require('./documentation.cjs').researchChange(db,p,origin.artifact,text+'\n'+reference,job.id,true);
   }else if(['story','epic'].includes(action)){
    result=await transaction(db,async client=>{
     const r=(await client.query('SELECT output FROM pm_proposal.runs WHERE id=$1 AND project=$2',[origin.plan,p.id])).rows[0];
     const item=r?.output[action==='story'?'stories':'epics'].find(s=>s.id===origin.item);
     assert(item);
     const field=action==='story'?'acceptanceCriteria':'scope';
     item[field]=[...(item[field]||[]),text+'\n'+reference];
     const updated=await require('./planning-v2/engine.cjs').edit(client,origin.plan,origin.planRevision,r.output);
     await client.query('INSERT INTO pm_workspace.events(project,actor,action,detail) VALUES($1,$2,$3,$4)',
      [p.id,actor,'Reviewed research change',{runId:origin.plan,item:item.id,revision:updated.revision,previousRevision:origin.planRevision,research:job.id}]);
     return {id:item.id,revision:updated.revision};
    });
   }else{
    const answer=await blockers.manual(p.id,{question_id:origin.question,researchRevision:origin.questionRevision,
     complete:body.complete===true,content:{response:text,evidence:[reference],assumptions:[],uncertainties:[],implications:[]}},actor);
    result={id:answer.id,version:answer.version,question:origin.question};
   }
   job.change={...decision,state:action==='blocker'?'proposed':'accepted',result};
  }
  job.decisions.push(decision);await save();return receipt();
 }
 if(action==='approve')assert(!p.content.investigations?.some(r=>r.id===job.id&&r.reports.at(-1)?.approved),
  'Approval already recorded in Feature research. Check the saved evidence.',409);
 assert(['plan','edit','stop','resume','cancel','poll','next','recover','finish','approve','publish'].includes(action));
 if(parent)assert(!['approve','publish'].includes(action));
 if(parent&&!auth){
  assert(!['approve','publish'].includes(action)&&(!planning||body.provider==='local'));
  // Project-only work cannot borrow a Feature credential or incur a paid reservation.
  auth={manager:{research:async(_,authorize,op,input)=>{
   if(op==='read')return policy;
   if(op==='reserve'){
    assert(policy.available==='local'&&input.provider==='local'&&input.index<Math.min(policy.iterations,policy.modelCalls,Math.floor(policy.searches/2)));
    job.localReservations??=[];
    assert(!job.localReservations.includes(input.index),'Round reserved.',409);
    job.localReservations.push(input.index);await save();return 0;
   }
   if(op==='lookup')return job.localReservations?.includes(input.index)?{}:null;
  }}};
 }
 const copy=p.content.investigations||[];
 p.content.investigations=planning?[]:[job];
 const lookup=async()=>{
  const retained=parent?{sources:[],status:'Project guidance'}:await require('./research.cjs').retainedResearch(db,p,planning?body.objective:job.objective);
  return {...retained,sources:[...retained.sources,...localContext]};
 };
 const commit=async()=>{
  if(['approve','publish'].includes(action)){
   const {instructions,decisions,selected,change,pins,journal,...shared}=job;
   shared.journal={evidence:journal.evidence,cache:{},calls:{}};
   p.content.investigations=[...copy.filter(r=>r.id!==job.id),shared];
   await require('./journey.cjs').save(db,p,'user','Reviewed contextual research',{action,id:job.id});
  }
  await save();
 };
 await investigate(db,p,body,{save:commit,lookup,auth,localContext,contextual:true,projectOnly:parent,activeKey:p.id+'/'+body.id});
 return receipt();
}
module.exports={handle};
