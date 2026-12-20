'use strict';
const {randomUUID}=require('node:crypto');
const {locked,currentWork}=require('./authority.cjs');
const {digest,check}=require('./revision.cjs');
const {verify}=require('./execution.cjs');

function step(job){
 const suite=job.spec.checks.regression[job.results.length-1];
 return job.results.length?suite:{suite:job.spec.checks.primary};
}
function match(job,request){
 check(job.id===request.jobId&&job.phase===request.phase&&job.attempt===request.attempt&&job.status==='running'&&
  job.lease?.until>Date.now()&&job.lease.hash===digest(request.token),'Stale worker lease');
}
async function claim(options){
 // Discover only identities here. The locked read below resolves all authority.
 const {rows}=await options.pool.query(`SELECT f.project_id AS id,w->>'id' AS work
 FROM pm_workspace.project_foundations f JOIN pm_workspace.projects p ON p.id=f.project_id
 CROSS JOIN LATERAL jsonb_array_elements(f.state->'work') w
 WHERE p.archived_at IS NULL AND f.state->>'migrationPending' IS DISTINCT FROM 'true' AND w->'execution'->>'status'='queued'
 ORDER BY (w->'execution'->>'queuedAt')::bigint,f.project_id`);
 for(const candidate of rows){
  const result=await locked({...options,id:candidate.id},async ctx=>{
   const work=ctx.state.work.find(w=>w.id===candidate.work);
   const job=work?.execution;
   if(job?.status!=='queued')return;
   try{
    currentWork(ctx.state,ctx.id,work.id);
    check(job.executor&&job.qa&&job.approval?.digest===job.digest,'Approved execution required');
    await verify(ctx,work,options);
   }catch(error){
    job.status=work.status='failed';
    job.failure='Admission changed. Review the Project, approval, repository and tracker.';
    await ctx.save('admission-held',{jobId:job.id,workId:work.id,reason:job.failure},job.executor.actor);
    return;
   }
   const token=randomUUID();
   job.status='running';
   job.lease={hash:digest(token),until:Date.now()+15*60*1000};
   const {repositoryId,branch,base,files}=job.spec;
   const next=step(job);
   await ctx.save('worker-claimed',{workId:work.id,jobId:job.id,phase:job.phase,attempt:job.attempt,lease:job.lease},job.executor.actor);
   return {projectId:ctx.id,workId:work.id,jobId:job.id,attempt:job.attempt,token,
    phase:job.phase,validation:!!job.spec.validation,repositoryId,branch,base,runnerBinding:job.spec.runnerBinding,files:job.results.length?undefined:files,
    head:job.head,featureId:next.featureId,manifestId:next.manifestId,suite:next.suite,revision:work.revision};
  });
  if(result)return {job:result};
 }
 return {job:null};
}
async function handle(options,request){
 if(request.action==='claim')return claim(options);
 check(['admit','finish','fail'].includes(request.action),'Invalid worker action');
 return locked({...options,id:request.projectId},async ctx=>{
  const work=currentWork(ctx.state,ctx.id,request.workId),job=work.execution;
  check(job,'Unknown Project job');
  const fingerprint=digest(request);
  if(job.lastReceipt===fingerprint)return {active:false,recorded:true};
  match(job,request);
  if(request.action!=='fail'){
   await verify(ctx,work,options);
   match(job,request);
   if(request.action==='admit'){
    job.lease.until=Date.now()+15*60*1000;
    await ctx.save('worker-progress',{jobId:job.id,attempt:job.attempt,workId:work.id,phase:job.phase,
     featureId:step(job).featureId,lease:job.lease},job.executor.actor);
    return {active:true};
   }
  }
  const next=step(job);
  const {head,checks}=request;
  if(request.action==='finish'){
   check(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(head)&&(job.spec.validation?head===job.spec.base:head!==job.spec.base)&&
    (!job.head||job.head===head)&&Array.isArray(checks)&&checks.length===next.suite.acceptanceCriteria.length&&
    next.suite.acceptanceCriteria.every((c,i)=>checks[i]?.id===c.id&&checks[i]?.passed===true),
    'Exact passing QA receipt required');
   job.head=head;
   job.results.push({featureId:next.featureId,manifestId:next.manifestId,head,passed:true,
    checks:checks.map(c=>({id:c.id,passed:true})),receipt:fingerprint});
   if(job.results.length<=job.spec.checks.regression.length){
    job.status='queued';
    job.phase='regression';
    job.queuedAt=Date.now();
   }else{
    job.status='tested';
    work.status='completed';
   }
  }else{
   job.status=work.status='failed';
   job.failure='Worker failed during '+job.phase;
  }
  job.lastReceipt=fingerprint;
  delete job.lease;
  await ctx.save('worker-'+request.action,{jobId:job.id,attempt:job.attempt,workId:work.id,featureId:next.featureId,
   manifestId:next.manifestId,phase:request.phase,receipt:fingerprint,results:job.results,status:job.status},job.executor.actor);
  return {active:false,recorded:true};
 });
}
module.exports={handle};
