'use strict';
const {transaction}=require('../iam/transaction.cjs');
const {digest,check}=require('./revision.cjs');
const bridge=require('./bridge.cjs');
let hierarchy;
function initialize(pool){hierarchy=pool;}

// Resolve membership with the caller's scoped client before entering the
// hierarchy transaction. Only lifecycle methods use the control connection.
async function scope(db,featureId){
 const {rows:[feature]}=await db.query('SELECT id,parent_project_id FROM pm_workspace.features WHERE id=$1',[featureId]);
 check(feature?.id===featureId,'Feature unavailable');
 if(!feature.parent_project_id)return null;
 check(hierarchy,'Project Foundation service unavailable');
 return feature.parent_project_id;
}
async function planning(db,p){
 const id=await scope(db,p.id);
 if(!id)return null;
 const result=await bridge.planning(hierarchy,p.id);
 check(result.projectId===id,'Feature moved to another Project');
 return result;
}
async function prepare(db,p,manifest,requirements,ask){
 const id=await scope(db,p.id);
 check(id&&id===p.parent_project_id,'Project changed');
 const impact=await bridge.prepare(hierarchy,p,manifest,requirements,ask);
 check(impact.command.base===p.projectFoundation.head,'Foundation changed during planning');
 return impact;
}
async function submit(db,featureId,impact,actor){
 const id=await scope(db,featureId);
 check(id,'Missing parent');
 return transaction(hierarchy,async control=>{
  const {row,id:parent}=await bridge.parent(control,featureId,true);
  check(id===parent,'Project changed');
  if(row.state.drafts.some(d=>d.digest===impact.content.digest&&!d.stale))return;
  await bridge.submit(control,featureId,actor,impact);
 });
}
async function decide(db,featureId,impact,approve,run){
 const id=await scope(db,featureId);
 check(id,'Missing parent');
 return transaction(hierarchy,async control=>{
  const {row,id:parent}=await bridge.parent(control,featureId,true);
  check(id===parent,'Project changed');
  const draft=row.state.drafts.find(x=>x.digest===impact.content.digest&&x.featureId===featureId);
  if(row.state.plans.some(p=>p.digest===impact.content.digest&&p.featureId===featureId))return run();
  check(draft&&!draft.stale&&draft.base===row.state.head,'Reassess against the latest Project Foundation');
  if(approve)check(!draft.items.some(i=>i.kind==='conflict')&&(row.state.head||draft.items.some(i=>i.kind==='addition')),'Resolve Foundation impact before approval');
  const record=await run();
  await bridge.decide(control,featureId,record,impact);
  return record;
 });
}
async function chatContext(db,id,state,manage){
 if(state.migrationPending)return {status:'Migration review required'};
 const summary={revision:state.head,components:state.components,work:state.work.map(({key,status})=>({key,status}))};
 if(!manage)return summary;
 const {rows}=await db.query("SELECT event->'revision' AS revision FROM pm_workspace.foundation_events WHERE project_id=$1 AND event ? 'revision' ORDER BY version",[id]);
 return {...summary,implementationDocumentation:state.implementationDocumentation,revisions:rows.map(({revision:r})=>({number:r.number,origin:r.origin,summary:r.summary,
  differences:r.diff.map(({before,after})=>({before,after}))})),plans:state.plans,drafts:state.drafts.map(({featureId,summary,items})=>({featureId,summary,items})),
  discovery:state.discovery?.findings,uncertainties:state.uncertainties};
}

async function inputs(db,id){
 const repositories=(await db.query('SELECT repository_id FROM pm_workspace.project_repositories WHERE project=$1 ORDER BY repository_id',[id])).rows.map(r=>r.repository_id);
 const sources=(await require('../source-intake.cjs').records(db,id)).filter(s=>s.projectOwner===id&&s.context&&s.indexed&&s.file)
  .map(({id,name,file,hash,revision})=>({id,name,file,hash,revision})).sort((a,b)=>a.id.localeCompare(b.id));
 return {repositories,sources,stamp:digest({repositories,sources})};
}
async function analyse({id,name,input,context,workspaceId,checkpoint},adapters={}){
 const sources=[];
 if(input.sources.length){
  const search=adapters.search||require('../folder-rag-http.cjs').bridge;
  const {results}=await search('/scoped/search',{query:'Architecture, dependencies, database schemas, APIs, deployment, security, conventions, risks and decisions',projectIds:[id]});
  for(const hit of results||[]){
   const source=input.sources.find(s=>hit.file===s.file||hit.file===s.file+'.txt');
   if(hit.projectId!==id||!source||!hit.excerpt||require('../guidance-reference.cjs').containsCredential(hit.excerpt))continue;
   sources.push({id:source.id,revision:source.hash,title:source.name,text:hit.excerpt});
  }
 }
 const project={id,name,content:{settings:{}}};
 const request={operation:'projects.create',scope:{workspaceId},interfaceAction:true};
 const report=await require('../iam/context.cjs').storage.run({context,request},()=>require('./discovery.cjs').discover({
  repositories:input.repositories,sources,checkpoint,runner:adapters.runner||require('../bootstrap/engine.cjs').runner,
  infer:adapters.infer||((...args)=>require('../bootstrap/architecture.cjs').infer(project,...args))
 }));
 return {...report,inputStamp:input.stamp};
}
async function admission(db,feature,binding,options){
 const id=await scope(db,feature.id);
 check(id===feature.parent_project_id,'Feature parent changed');
 const {read}=require('./service.cjs');
 const row=await read(hierarchy,id);
 const result=await require('./admission.cjs').verify(row,feature,binding,options,{
  owned:async(project,repo)=>(await hierarchy.query('SELECT 1 FROM pm_workspace.project_repositories WHERE project=$1 AND repository_id=$2',[project,repo])).rowCount===1,
  verify:async(work,proof)=>{
   const call=options.tracker||require('../planning-v2/publication.cjs').client({parentId:id});
   const current=await call('GET','/api/v3/work_packages/'+work.publication.trackerId);
   check(current.id===work.publication.trackerId&&current._links.project.href==='/api/v3/projects/'+work.destination&&
    current.lockVersion===proof.lockVersion,'Published Foundation work changed');
   const runner=options.runner||require('../foundation-controller.cjs').runner;
   const target=await runner('POST','repository-state',{repositoryId:proof.repositoryId,branch:proof.branch});
   check(target.repositoryId===proof.repositoryId&&target.branch===proof.branch&&target.sha===proof.target,'Revalidate the repository target');
   const live=await runner('POST','base-proof',{repositoryId:proof.repositoryId,base:proof.base,target:proof.target,prerequisites:[proof.integration]});
   check(live.ancestryVerified&&live.base===proof.base&&live.target===proof.target&&!live.conflict&&!live.targetRevoked,'Repository proof changed');
   return proof;
  }
 });
 check((await read(hierarchy,id)).version===row.version,'Foundation changed during verification');
 return result;
}
async function reconcileApproved(db,featureId,attemptId,record){
 const candidate=await require('../bootstrap/state.cjs').candidate(db,featureId,attemptId);
 if(!candidate.artifacts.some(a=>a.logical_id==='foundation-documentation'&&a.content.pages?.['Foundation Impact']))return;
 const session=require('../iam/context.cjs').storage.getStore();
 check(session?.context?.actorId&&!session.service&&session.request?.operation==='approval.decide'&&
  session.request.scope?.projectId===featureId&&session.request.version===record.revision,'Authenticated Feature approval required');
 const parentId=await scope(db,featureId);
 check(parentId,'Project required');
 return transaction(hierarchy,control=>require('./promotion.cjs').reconcile(control,featureId,parentId,candidate,record,session.context.actorId));
}
// Admission reads the caller-visible Feature first. Only a matching approved
// projection can supply prerequisites. No user-supplied evidence is accepted.
async function checkStory(db,p,manifest,binding,wp,options){
 const parent=await scope(db,p.id);
 check(parent&&(!p.parent_project_id||parent===p.parent_project_id),'Review the Feature parent before dispatch.');
 return transaction(hierarchy,async control=>{
  const row=await require('./service.cjs').read(control,parent);
  check(!row.state.migrationPending,'Project Foundation migration review required before dispatch.');
  check(!row.archived_at,'Project archived');
  const plan=row.state.plans.find(x=>x.featureId===p.id&&x.manifestId===manifest.id);
  check(plan?.projectId===parent&&plan.reviewId===p.content.bootstrap.approvedArtifacts['foundation-documentation'].id,
   'Review or retry the approved Foundation Impact projection before dispatch.');
  const {dependencies,assertVerified}=require('./prerequisites.cjs');
  const required=dependencies(row.state,p.id,manifest,binding);
  if(!required.length)return;
  const settings=p.content.settings||{};
  const repo=options.repositoryId||settings.repositoryId;
  const branch=options.baseBranch||settings.baseBranch||'main';
  const base=options.base||settings.baseSha;
  const pins=[];
  for(const work of required){
   assertVerified(row,work,{parentId:parent,repositoryId:repo,branch,base});
   const proof=work.evidence;
   if(proof.projectExecution){
    const job=work.execution;
    check(job?.id===proof.projectExecution&&job.status==='verified'&&!job.revoked&&job.head===proof.integration_sha&&
     digest([job.id,job.integration,job.results])===proof.evidenceRevision&&
     job.spec.generation===await require('./authority.cjs').ownership(control,parent,repo),
     'Revalidate Project execution evidence');
    pins.push([work.id,proof.evidenceRevision,job.id,proof.gate2,work.publication.trackerId]);
    continue;
   }
   // Read only a truth value for the exact source, never another Feature's content.
   const live=await control.query(`SELECT 1 FROM pm_workspace.features f
    JOIN pm_workspace.project_repositories r ON r.project=f.parent_project_id AND r.repository_id=$4
    WHERE f.id=$1 AND f.parent_project_id=$2 AND f.workspace_id=$3
    AND f.content->'archived' IS DISTINCT FROM 'true'::jsonb
    AND f.content->'approvals'->$5::text @> $6::jsonb
    AND f.content->'foundationExecution'->>'state'='Ready'
    AND f.content->'foundationExecution'->>'repositoryId'=$4
    AND f.content->'foundationExecution'->>'authorityHeld' IS DISTINCT FROM 'true'
    AND EXISTS (SELECT 1 FROM jsonb_array_elements(f.content->'foundationExecution'->'nodes') n
      WHERE n->>'kind'='foundation' AND n->>'executable'='true'
      AND n->'receipt'->>'trackerId'=$8 AND n->'receipt'->'baseline'->>'project'=$9
      AND n->'integration'->>'repository_id'=$4
      AND n->'integration'->>'approval'=$5 AND n->'integration'->>'integration_sha'=$7
      AND n->'integration'->>'accepted'='true' AND n->'integration'->'qa'->>'verified'='true'
      AND n->'integration'->>'invalidated' IS DISTINCT FROM 'true'
      AND n->>'superseded' IS DISTINCT FROM 'true'
      AND n->'integration'->>'readinessEpoch'=f.content->'foundationExecution'->>'epoch')`,
    [proof.sourceId,parent,row.workspace_id,repo,proof.gate2.id,JSON.stringify(proof.gate2),proof.integration_sha,String(work.publication.trackerId),String(work.publication.destination)]);
   check(live.rowCount===1,'Refresh the accepted implementation and Gate 2 evidence for '+work.key+'.');
   pins.push([work.id,proof.evidenceRevision,proof.sourceId,proof.gate2,work.publication.trackerId]);
  }
  const pin=digest({parent,feature:p.id,wp:String(wp),manifest:manifest.id,repo,branch,base,pins});
  if(options.requireExecutionApproval||options.gate1){
   const approval=p.content.approvals?.[options.gate1];
   check(approval?.status==='approved'&&approval.gate==='gate1'&&approval.wp===String(wp)&&
    approval.repository_id===repo&&approval.base_branch===branch&&approval.base_sha===base&&
    approval.projectFoundationProof===pin,'Foundation evidence changed or approval was revoked. Review a new Gate 1 story revision.');
  }
  return pin;
 });
}
async function projectWorker(body){
 check(hierarchy,'Project Foundation service unavailable');
 return require('./queue.cjs').handle({pool:hierarchy},body);
}
module.exports={projectWorker,checkStory,initialize,planning,prepare,submit,decide,chatContext,inputs,analyse,admission,reconcileApproved};
