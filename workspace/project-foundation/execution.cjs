'use strict';
const {randomUUID}=require('node:crypto');
const {locked,recheck,ownership,currentWork,dependencyPins}=require('./authority.cjs');
const {digest,check}=require('./revision.cjs');
const {change,checks}=require('./changes.cjs');
const {intent,publish}=require('./delivery.cjs');
const controls=['prepareValidation','prepareExecution','approveExecution','dispatchWork','retryWork','cancelWork','revokeExecution','approveIntegration','confirmIntegration'];
const actions=[...controls,'proposeChange','approveChange','rejectChange','syncDocumentation'];
const sha=/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;

function pins(ctx,work){
 const {row,state,id}=ctx;
 const receipt=work.publication;
 check(receipt?.trackerId&&receipt.destination===Number(row.tracker_project_id)&&receipt.bindingRevision===row.binding_revision,
  'Publish or reconcile the Project Task first');
 return {projectId:id,workspaceId:row.workspace_id,workId:work.id,revision:work.revision,
  head:state.head,receipt,dependencies:dependencyPins(state,work)};
}
async function verifyTracker(ctx,work,transport){
 const {id,row,state}=ctx;
 const pin=intent(id,{...row,state:{...state,work:[{...work,status:'pending',evidence:null}]}},work.id,row.binding_revision);
 const receipt=await publish(pin,work.publication,transport||require('../planning-v2/publication.cjs').client({parentId:id}),
  ()=>{throw Error('Execution cannot publish work');});
 check(receipt.digest===work.publication.digest&&receipt.trackerId===work.publication.trackerId&&
  receipt.lockVersion===work.publication.lockVersion,'Project Task changed since publication');
}
async function repositoryState(options,{repositoryId,branch}){
 const runner=options.repositoryState||((body)=>require('../foundation-controller.cjs').runner('POST','repository-state',body));
 const target=await runner({repositoryId,branch,projectExecution:true});
 check(/^[a-f0-9]{64}$/.test(target.runnerBinding),'Refresh the Project Runner binding');
 return target;
}
async function verify(ctx,work,options,integrated=false){
 const {db,row,state,id}=ctx;
 const job=work.execution,spec=job.spec;
 check(!job.revoked&&job.digest===digest(spec)&&digest(spec.scope)===digest(pins(ctx,work)),'Execution scope changed');
 check(spec.generation===await ownership(db,id,spec.repositoryId),'Repository registration changed');
 check(digest(spec.checks)===digest(await checks(db,id,state,work)),'Regression or acceptance scope changed');
 for(const pin of [job.author,job.approval,job.executor,job.qa,job.integration].filter(Boolean))await recheck(db,row,pin);
 await verifyTracker(ctx,work,options.transport);
 if(spec.validation){
  const proof=await require('../foundation-controller.cjs').runner('POST','base-proof',{
   repositoryId:spec.repositoryId,base:spec.base,target:spec.base,
   prerequisites:[{repository_id:spec.repositoryId,integration_sha:spec.validation.commit,
    accepted:true,qa:{verified:true},approval:spec.validation.approval}]});
  check(proof.ancestryVerified&&proof.base===spec.base&&proof.target===spec.base&&!proof.targetRevoked,
   'The accepted implementation is absent from the selected base');
 }
 const target=await repositoryState(options,spec);
 check(spec.runnerBinding===target.runnerBinding,'Runner repository or policy changed');
 check(target.repositoryId===spec.repositoryId&&target.branch===spec.branch&&target.sha===(integrated?job.head:spec.base),
  'Repository target changed or integration has not landed');
}
function approve(ctx,job){
 const decision=ctx.grant('approval.decide',{...job.resource,executionIdentityId:job.executor?.actor,
  version:job.head||job.digest});
 check(decision.actor!==job.author.actor&&decision.actor!==job.executor?.actor,'Independent human approval required');
 return {...decision,at:new Date().toISOString(),digest:job.digest};
}
function release(state,work,job){
 for(const regression of job.spec.checks.regression){
  const plan=state.plans.find(p=>p.digest===regression.digest&&p.featureId===regression.featureId);
  check(plan&&job.results.some(r=>r.featureId===plan.featureId&&r.manifestId===plan.manifestId&&r.passed&&r.head===job.head),
   'Affected Feature regression is incomplete');
  plan.regressionReceipts={...plan.regressionReceipts,[work.key]:{job:job.id,revision:work.revision,head:job.head}};
  const changed=state.components.filter(c=>plan.keys.includes(c.key)&&c.revision>plan.revision);
  if(changed.every(c=>plan.regressionReceipts[c.key]?.revision===c.revision)){
   plan.reassess=false;
   plan.validatedRevision=state.head;
  }
 }
}
async function command(options){
 const {body}=options;
 if(body.action==='syncDocumentation')return require('./documentation.cjs').sync(options);
 return locked(options,async ctx=>{
  const {db,id,state,row,grant,save,actor}=ctx;
  check(row.version===body.version,'Reload Project Foundation before continuing');
  if(!controls.includes(body.action))return change(ctx,body);
  const work=currentWork(state,id,body.workId);
  let job=work.execution;
  if(['prepareValidation','prepareExecution'].includes(body.action)){
   const author=grant('plans.edit');
   const validation=body.action==='prepareValidation';
   const prior=work.evidence;
   const {repositoryId,branch,base}=body;
   const files=validation?{}:body.files;
   if(validation){
    check(prior?.accepted&&!prior.invalidated&&prior.projectExecution===job?.id&&job.status==='verified'&&
     job.integration?.head_sha===prior.integration_sha&&prior.repositoryId===repositoryId&&prior.branch===branch,
     'Revalidation requires an accepted Project integration on this branch');
   }else{
    check(!job||['failed','cancelled','revoked','prepared'].includes(job.status),'Execution already active');
    check(!prior||prior.invalidated,'Work already verified');
   }
   check(typeof branch==='string'&&branch.length&&sha.test(base)&&typeof repositoryId==='string'&&
    (!work.repositories?.length||work.repositories.includes(repositoryId)),'Review the approved repository and exact base');
   if(!validation)check(files&&Object.getPrototypeOf(files)===Object.prototype&&Object.keys(files).length&&Object.keys(files).length<=50&&
    Object.values(files).every(text=>typeof text==='string')&&Buffer.byteLength(JSON.stringify(files))<=256000,
    'Supply the exact proposed UTF-8 files for review');
   check(!Object.values(files).some(require('../guidance-reference.cjs').containsCredential),'Remove credentials before submitting files');
   const generation=await ownership(db,id,repositoryId);
   const {runnerBinding}=await repositoryState(options,{repositoryId,branch});
   if(validation)check(job.spec.generation===generation,'Repository re-registered. Review the original implementation.');
   const spec={scope:pins(ctx,work),repositoryId,branch,base,files,generation,runnerBinding,
    validation:validation?{commit:prior.integration_sha,approval:prior.gate2.id,revision:prior.evidenceRevision}:null,
    checks:await checks(db,id,state,work)};
   job=work.execution={resource:await require('./authority.cjs').reviewScope(db,row,actor,digest(spec)),id:randomUUID(),spec,digest:digest(spec),status:'prepared',author,attempt:0,results:[]};
   if(validation){
    job.head=base;
    prior.invalidated=true;
   }
   await verify(ctx,work,options);
   work.status='pending';
  }else{
   check(job&&job.id===body.jobId&&job.digest===body.digest,'Stale execution review');
   if(body.action==='cancelWork'||body.action==='revokeExecution'){
    const revoke=body.action==='revokeExecution';
    if(revoke)approve(ctx,job);else grant('execution.control');
    check(revoke||!['verified','integrated','revoked'].includes(job.status),'Revoke the approval instead');
    job.status=revoke?'revoked':'cancelled';
    job.revoked=true;
    delete job.lease;
    if(work.evidence)work.evidence.invalidated=true;
    work.status='drift';
   }else{
    await verify(ctx,work,options,body.action==='confirmIntegration');
    if(body.action==='approveExecution'){
     check(job.status==='prepared','Review a prepared execution');
     job.approval=approve(ctx,job);
     job.status='approved';
    }else if(['dispatchWork','retryWork'].includes(body.action)){
     const retry=body.action==='retryWork';
     check(job.approval?.digest===job.digest&&job.approval.actor!==actor,'A separate execution approval is required');
     check(retry?job.status==='failed'||job.status==='running'&&job.lease.until<=Date.now():job.status==='approved',
      'Execution already dispatched or awaiting review');
     job.executor=grant('development.execute');
     job.qa=grant('qa.execute');
     job.status='queued';
     job.phase=job.spec.validation?'validation':'implementation';
     job.results=[];
     job.attempt++;
     delete job.lease;
     delete job.failure;
     job.queuedAt=Date.now();
     work.status='underway';
    }else if(body.action==='approveIntegration'){
     check(job.status==='tested'&&job.head===body.head&&sha.test(job.head),'Review the exact tested commit');
     job.integration={...approve(ctx,job),id:randomUUID(),status:'approved',gate:'gate2',
      wp:String(work.publication.trackerId),head_sha:job.head};
     job.status='accepted';
    }else{
     grant('execution.control');
     check(job.status==='accepted'&&job.integration?.head_sha===job.head&&job.results.length===1+job.spec.checks.regression.length,
      'Complete QA, regressions and Gate 2 first');
     release(state,work,job);
     job.status=work.status='verified';
     work.evidence={projectId:id,workId:work.id,status:'ready',accepted:true,qa:{verified:true},gate2:job.integration,
      repositoryId:job.spec.repositoryId,branch:job.spec.branch,base:job.head,integration_sha:job.head,
      projectExecution:job.id,validUntil:Date.now()+86400000,evidenceRevision:digest([job.id,job.integration,job.results])};
    }
   }
  }
  return save(body.action,{workId:work.id,job:structuredClone(job)});
 });
}
module.exports={actions,command,verify};
