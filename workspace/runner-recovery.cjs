'use strict';
const {fetch}=require('./http-client.cjs');
const isPreflight=job=>job?.state==='interrupted'&&job.attempt_number===0&&job.result?.code==='worker_preflight_failed'&&job.result.execution_started===false;
function recorded(project,id){
 if(!/^job_[a-f0-9]{32}$/.test(id||''))throw Error('Select a recorded Runner job.');
 const job=Object.values(project.content.jobs||{}).find(row=>row.job_id===id);
 if(!job)throw Error('Runner job is not recorded in this project.');
 return job;
}
async function read(project,id,settings,request=fetch){
 const local=recorded(project,id);
 if(!settings.runnerUrl||!settings.runnerToken)throw Error('Runner connection is not configured.');
 const response=await request(settings.runnerUrl+'/v1/jobs/'+id,{headers:{Authorization:'Bearer '+settings.runnerToken},redirect:'error',timeoutMs:5000});
 if(!response.ok)throw Error('Runner status returned '+response.status+'. Refresh and try again.');
 const job=await response.json(),wp=String(local.work_package_id||local.idempotency_key?.split(':')[0]||'');
 if(job.job_id!==id||!wp||String(job.work_package_id)!==wp||local.run_id&&job.run_id!==local.run_id)throw Error('Runner job ownership does not match its project record.');
 return {...job,preflightResumeAllowed:isPreflight(job)};
}
async function list(project,settings,request=fetch){
 const all=Object.values(project.content.jobs||{}).filter(job=>job.job_id);
 const jobs=all.filter(job=>!['finished','cancelled','failed','dispatch_failed','succeeded','completed'].includes(job.state));
 const result=all.filter(job=>!jobs.includes(job)).map(job=>({...job,preflightResumeAllowed:false}));let index=0;
 await Promise.all(Array.from({length:Math.min(4,jobs.length)},async()=>{
  while(index<jobs.length){const local=jobs[index++];
   try{result.push(await read(project,local.job_id,settings,request));}
   catch(error){result.push({job_id:local.job_id,state:local.state,preflightResumeAllowed:false,statusUnavailable:true,error:error.message});}
  }
 }));
 return result;
}
async function resumePreflight(db,project,body,settings,request=fetch){
 const local=recorded(project,body.job_id),job=await read(project,body.job_id,settings,request);
 if(!isPreflight(job))throw Error('Only jobs confirmed unstarted after a preflight failure can resume here. Refresh status.');
 const scope=require('./feature-tracker-scope.cjs'),binding=await scope.parentBinding(db,project.id);
 if(binding){
  if(Number(job.tracker_project_id)!==binding.trackerProjectId||job.feature_id&&job.feature_id!==project.id||
     job.binding_revision!=null&&String(job.binding_revision)!==binding.bindingRevision||
     !scope.matchesRecordedBinding(local,project.id,binding,job.repository_id))
   throw Error('Runner destination no longer matches this Feature. Reconcile the original job.');
  await scope.assertOwned(db,project.id,job.work_package_id);
  if(!job.repository_id)throw Error('Runner repository identity is unavailable. Reconcile the original job.');
  await require('./project-hierarchy.cjs').assertRunnerOwnership(db,project.id,binding.trackerProjectId,[job.repository_id]);
 }
 const control=(await db.query('SELECT state FROM pm_workspace.execution_controls WHERE project=$1',[project.id])).rows[0];
 if(['paused','aborted'].includes(control?.state))throw Error('Resume project scheduling before resuming this job.');
 const response=await request(settings.runnerUrl+'/v1/jobs/'+job.job_id+'/resume',{method:'POST',headers:{Authorization:'Bearer '+settings.runnerToken,'Content-Type':'application/json'},redirect:'error',timeoutMs:15000,
  body:JSON.stringify({expected_state:job.state,expected_fencing_token:job.fencing_token,reason:'Resume a confirmed unstarted job after correcting preflight setup.'})});
 if(!response.ok)throw Error('Runner resume returned '+response.status+'. Refresh status before retrying.');
 const resumed=await response.json();
 if(resumed.job_id!==job.job_id||String(resumed.work_package_id)!==String(job.work_package_id)||resumed.state!=='queued'||resumed.attempt_number!==0)throw Error('Runner did not confirm requeue. Refresh status before retrying.');
 Object.assign(local,resumed);
 await require('./execution.cjs').persist(db,project,'user','Resumed unstarted Runner job',{job_id:job.job_id});
 return resumed;
}
module.exports={isPreflight,read,list,resumePreflight};
