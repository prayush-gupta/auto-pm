'use strict';
const {hash,transaction}=require('../planning-modes.cjs');
const state=require('./state.cjs');
function diff(before,after){
 const changes=[];
 if(hash(before.patternBinding||null)!==hash(after.patternBinding||null))changes.push({kind:'patternBinding',id:'architecture-pattern',change:'modified',before:before.patternBinding||null,after:after.patternBinding||null});
 for(const key of ['components','decisions','dataFlows','foundationRequirements','acceptanceCriteria']){
  const old=new Map(before[key].map(i=>[i.id,i])),next=new Map(after[key].map(i=>[i.id,i]));
  for(const id of new Set([...old.keys(),...next.keys()]))if(hash(old.get(id)||null)!==hash(next.get(id)||null))changes.push({kind:key,id,change:!old.has(id)?'added':!next.has(id)?'removed':'modified',before:old.get(id)||null,after:next.get(id)||null});
 }
 for(const key of ['commands','files','targets','authentication','authorization','repositoryStructure','infrastructure','observability','runtimes','databases'])if(hash(before[key])!==hash(after[key]))changes.push({kind:key,id:key,change:'modified',before:before[key],after:after[key]});
 return changes;
}
const source=(id,value)=>({sourceType:'spec',sourceId:id,sourceHash:hash(value),sourceUrl:'/doc/'+id,approvalStatus:'approved',verbatim:JSON.stringify(value),entity:'Architecture',attribute:'baseline',kind:'requirement'});
function affectsBinding(change,binding){
 const ids=change.kind==='components'?[change.id]:change.kind==='decisions'?[...(change.before?.componentIds||[]),...(change.after?.componentIds||[])]:change.kind==='dataFlows'?[change.before?.from,change.before?.to,change.after?.from,change.after?.to]:null;
 return !ids||!binding?.componentIds?.length||binding.componentIds.some(id=>ids.includes(id));
}
async function revision(db,p,before,after,actor){
 if(!before)return {findings:[]};
 const changes=diff(before.content,after.content),bindings=p.content.bootstrap?.workPackages||{};
 const findings=changes.map(change=>{
  const affectedWorkPackages=Object.entries(bindings).filter(([,b])=>affectsBinding(change,b)).map(([id])=>id);
  return {origin:'architecture',gapHash:hash({before:before.id,after:after.id,change}),type:'architecture_revision',severity:'medium',confidence:1,
   reason:change.kind+' '+change.id+' '+change.change,change,affectedWorkPackages,a:source(before.id,change.before),b:source(after.id,change.after)};
 });
 return require('../recon-store.cjs').recordStructuredFindings(db,p.id,'architecture-'+after.id,actor,[{id:before.id,hash:before.content_hash},{id:after.id,hash:after.content_hash}],findings);
}
async function drift(pool,projectId,actor,key){
 const manifest=await state.approved(pool,projectId,'stack-manifest');if(!manifest)throw Error('Approve architecture before drift inspection');
 const p=(await pool.query('SELECT * FROM pm_workspace.features WHERE id=$1',[projectId])).rows[0];
 const inventory=await require('./engine.cjs').runner('discovery',{repository_id:p.content.settings?.repositoryId});
 const changes=manifest.content.evidence.flatMap(e=>{const current=inventory.files.find(f=>f.path===e.path);return current?.sha256===e.sha256?[]:[{path:e.path,expected:e.sha256,observed:current?.sha256||'missing'}];});
 const db=await pool.connect();try{return await transaction(db,async()=>{
  await db.query('SELECT id FROM pm_workspace.features WHERE id=$1 FOR UPDATE',[projectId]);
  return require('../recon-store.cjs').recordStructuredFindings(db,projectId,'drift-'+key,actor,[{id:manifest.id,hash:manifest.content_hash},{commit:inventory.commit}],changes.map(change=>({
   origin:'architecture',gapHash:hash({manifest:manifest.id,change}),type:'architecture_drift',severity:'medium',confidence:1,
   reason:'Observed configuration differs from approved evidence: '+change.path,change,affectedWorkPackages:Object.keys(p.content.bootstrap.workPackages||{}),
   a:source(manifest.id,change.expected),b:source(inventory.commit,change.observed)})));
 });}finally{db.release();}
}
async function correction(db,projectId,operationId){
 const operation=(await db.query("SELECT result_ref FROM pm_planning.operations WHERE id=$1 AND project_id=$2 AND kind='recon_followup_review' AND status='succeeded'",[operationId,projectId])).rows[0];
 const result=operation?.result_ref;
 if(result?.state!=='approved_for_review_flow'||result.next!=='bootstrap_revision_review'||!result.bootstrapReview)throw Error('Approve this architecture gap follow-up before generation');
 const baseline=await state.approved(db,projectId,'stack-manifest',{allowStale:true});
 if(baseline?.id!==result.bootstrapReview.baselineId)throw Error('Architecture baseline changed; review this gap follow-up again');
 const evidence=result.bootstrapReview.evidence;
 if(evidence.type==='architecture_drift'){
  const discovery=await state.approved(db,projectId,'discovery');
  const observed=discovery?.content.files?.find(f=>f.path===evidence.change.path)?.sha256||'missing';
  if(observed!==evidence.change.observed)throw Error('Refresh and approve discovery and requirements before correcting this repository drift');
 }
 return result;
}
async function resolve(db,projectId,operationId,artifact,actor,reason){
 const identity=projectId+':bootstrap-recon-resolution:'+operationId;
 const previous=(await db.query("SELECT request_hash,result_ref FROM pm_planning.operations WHERE project_id=$1 AND idempotency_key=$2 AND kind='recon_resolution' AND status='succeeded'",[projectId,identity])).rows[0];
 if(previous){
  if(previous.request_hash!==hash({findingId:previous.result_ref.findingId,artifact:artifact.id}))throw Error('Architecture resolution identity conflict');
  return previous.result_ref;
 }
 const followup=await correction(db,projectId,operationId),findingId=followup.bootstrapReview.findingId;
 if(artifact.id===followup.bootstrapReview.baselineId)throw Error('Correction must produce a new reviewed architecture artifact');
 const evidence=followup.bootstrapReview.evidence;
 if(evidence.type==='architecture_drift'){
  const observed=artifact.content.evidence.find(e=>e.path===evidence.change.path)?.sha256||'missing';
  if(observed!==evidence.change.observed)throw Error('Corrective manifest does not include the reviewed repository evidence');
 }
 const {randomUUID}=require('node:crypto');
 const result={findingId,followupId:operationId,artifactId:artifact.id,manifestHash:artifact.content_hash,actor,reason,at:new Date().toISOString()};
 await db.query("INSERT INTO pm_planning.operations(id,project_id,parent_id,kind,idempotency_key,request_hash,status,max_attempts,result_ref,finished_at) VALUES($1,$2,$3,'recon_resolution',$4,$5,'succeeded',1,$6,now()) ON CONFLICT(idempotency_key) DO NOTHING",[randomUUID(),projectId,operationId,identity,hash({findingId,artifact:artifact.id}),result]);
 return result;
}
module.exports={diff,revision,drift,affectsBinding,correction,resolve};
