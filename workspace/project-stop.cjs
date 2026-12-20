const {fetch}=require('./http-client.cjs');
const cancellable=new Set(['queued','running','paused','interrupted']);
function recordedJobs(project){
 const attempts=Object.values(project.content.jobs??{});
 const qa=attempts.flatMap(job=>['stageOne','blind'].map(phase=>{
  const retained=job.integration?.qa?.[phase];
  return retained?.jobId?{job_id:retained.jobId,work_package_id:retained.request?.work_package?.id}:null;
 }).filter(Boolean));
 return [...attempts,...qa].filter(job=>/^job_[a-f0-9]+$/.test(job.job_id??''));
}
function integrationProcessUrl(project,settings){
 const local=Object.values(project.content.jobs??{}).some(job=>job.integration?.worktree);
 if(local&&project.parent_project_id)return settings.runnerUrl+'/v1/integrations/processes/'+project.parent_project_id+'/'+project.id;
}
async function cancelRunnerJobs(project,settings,request=fetch){
 const recorded=recordedJobs(project);
 const result={cancelled:[],errors:[]};
 const integrationUrl=integrationProcessUrl(project,settings);
 if(!recorded.length&&!integrationUrl)return result;
 if(!settings.runnerUrl||!settings.runnerToken)return {...result,errors:['Runner connection is not configured.']};
 const headers={'Content-Type':'application/json',Authorization:'Bearer '+settings.runnerToken};
 if(integrationUrl)try{
  const response=await request(integrationUrl+'/abort',{method:'POST',headers,redirect:'error',signal:AbortSignal.timeout(15000)});
  if(!response.ok)throw Error('Runner could not stop integration processes.');
  const stopped=await response.json();
  result.integrationCancelled=stopped.cancelled;
  if(stopped.unconfirmed)result.errors.push('Runner could not confirm all integration process cancellations.');
 }catch(error){result.errors.push(error.message);}
 for(const job of recorded){
  try{
   const url=settings.runnerUrl+'/v1/jobs/'+job.job_id;
   const response=await request(url,{headers,redirect:'error',signal:require("./timeout-policy.cjs").signal("workspace.project-stop.request.1",15000)});
   if(!response.ok)throw Error('Runner read returned '+response.status);
   const current=await response.json();
   const wp=String(job.work_package_id||job.idempotency_key?.split(':')[0]||'');
   if(current.job_id!==job.job_id||!wp||String(current.work_package_id)!==wp)throw Error('Runner job ownership does not match its project record.');
   if(!cancellable.has(current.state))continue;
   const cancel=await request(url+'/cancel',{method:'POST',headers,redirect:'error',signal:require("./timeout-policy.cjs").signal("workspace.project-stop.request.2",15000),body:JSON.stringify({expected_state:current.state,expected_fencing_token:current.fencing_token,reason:'User requested project execution stop.'})});
   if(!cancel.ok)throw Error('Runner cancel returned '+cancel.status+'; refresh and retry.');
   const stopped=await cancel.json();if(stopped.job_id!==job.job_id||stopped.state!=='cancelled')throw Error('Runner did not confirm cancellation.');
   result.cancelled.push(job.job_id);
  }catch(error){result.errors.push(job.job_id+': '+error.message);}
 }
 return result;
}
// Persisted job receipts can lag Runner completion. Read candidate jobs before
// reporting them as active; a stale "queued" receipt must not enable Stop.
async function executionStatus(db,project,settings,request=fetch){
 const counts=await db.query(`SELECT
  (SELECT count(*)::int FROM pm_workspace.lifecycle_operations WHERE project=$1 AND state IN ('queued','running')) AS lifecycle,
  (SELECT count(*)::int FROM pm_workspace.artifact_answer_queue WHERE project=$1) AS answers`,[project.id]);
 const recorded=[...new Map(recordedJobs(project).filter(j=>!j.state||cancellable.has(j.state)).map(j=>[j.job_id,j])).values()];
 let runnerJobs=0,index=0;const errors=[];
 const integrationUrl=integrationProcessUrl(project,settings);
 if(integrationUrl)try{
  if(!settings.runnerUrl||!settings.runnerToken)throw Error('Runner connection is not configured.');
  const response=await request(integrationUrl,{headers:{Authorization:'Bearer '+settings.runnerToken},redirect:'error',signal:AbortSignal.timeout(3000)});
  if(!response.ok)throw Error('Runner integration status is unavailable.');
  runnerJobs=(await response.json()).active;
 }catch(error){errors.push(error.message);}
 async function inspect(){
  while(index<recorded.length){const job=recorded[index++];
   try{
    if(!settings.runnerUrl||!settings.runnerToken)throw Error('Runner connection is not configured.');
    const response=await request(settings.runnerUrl+'/v1/jobs/'+job.job_id,{headers:{Authorization:'Bearer '+settings.runnerToken},redirect:'error',signal:require("./timeout-policy.cjs").signal("workspace.project-stop.request.3",3000)});
    if(!response.ok)throw Error('Runner read returned '+response.status);
    const actual=await response.json(),wp=String(job.work_package_id||job.idempotency_key?.split(':')[0]||'');
    if(actual.job_id!==job.job_id||!wp||String(actual.work_package_id)!==wp)throw Error('Runner job ownership does not match its project record.');
    if(['queued','running'].includes(actual.state))runnerJobs++;
   }catch(error){errors.push(job.job_id+': '+error.message);}
  }
 }
 await Promise.all(Array.from({length:Math.min(4,recorded.length)},inspect));
 const local=require('./project-control.cjs').status(project.id),lifecycleOperations=counts.rows[0].lifecycle,queuedAnswers=counts.rows[0].answers;
 return {...local,lifecycleOperations,queuedAnswers,runnerJobs,unknown:errors.length>0,errors,
  hasActiveExecution:local.active>0||lifecycleOperations>0||queuedAnswers>0||runnerJobs>0};
}
// Fence existing owners without changing the feature's scheduling preference.
async function cancelPendingWork(pool,project){
 return require('./planning-modes.cjs').projectTransaction(pool,async db=>{
  await db.query('SELECT id FROM pm_workspace.features WHERE id=$1 FOR UPDATE',[project]);
  if((await db.query("SELECT to_regclass('pm_proposal.runs') AS installed")).rows[0]?.installed)
   await db.query(`UPDATE pm_proposal.runs SET state='failed',owner_token=NULL,generation=generation+1,lease_until=NULL
    WHERE project=$1 AND state='running'`,[project]);
  const queued=await db.query(`UPDATE pm_workspace.lifecycle_operations SET state='failed',
   owner_token=NULL,generation=generation+1,lease_until=NULL,
   result=jsonb_build_object('code','PROJECT_EXECUTION_STOPPED','error','Stopped by the user. Saved checkpoints are retained.')
   WHERE project=$1 AND state IN ('queued','running') RETURNING id`,[project]);
  const answers=await db.query('DELETE FROM pm_workspace.artifact_answer_queue WHERE project=$1 RETURNING artifact',[project]);
  return {queued,answers};
 });
}
module.exports={cancelRunnerJobs,executionStatus,cancelPendingWork};
