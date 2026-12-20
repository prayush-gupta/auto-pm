'use strict';
const assessment=require('./qa-assessment.cjs');
const {storage}=require('../iam/context.cjs');
const lifecycle=require('./lifecycle.cjs');
const integration=require('./index.cjs');
const {hash}=require('../planning-modes.cjs');
const {fetch}=require('../http-client.cjs');

async function withAutomaticScope(db,manager,featureId,run){
 return storage.run({service:true,integrationManager:{manager,async authorize(action,scope){
  if(!['read','publish'].includes(action)||scope.featureId!==featureId)return false;
  const {rows:[row]}=await db.query(`SELECT f.content,c.state FROM pm_workspace.features f
   LEFT JOIN pm_workspace.execution_controls c ON c.project=f.id WHERE f.id=$1 AND f.parent_project_id=$2`,[featureId,scope.projectId]);
  return row?.content?.liveExecutionAuto?.enabled===true&&!['paused','aborted'].includes(row.state);
 }}},run);
}

async function groom(db,feature,verifyPublication){
 const tracker=feature.content.integrationTracker;
 const connection=await integration.boundConnection(feature.id,tracker.connectionId);
 const from=connection.resources.groomingPendingStatus;
 if(!from)return;
 const inventory=await integration.nativeOperation(feature.id,tracker.connectionId,'listWork',{});
 if(inventory.state!=='succeeded')return;
 const plan=feature.content.documentation;
 const artifact='pm/work-breakdown.json';
 const version=plan?.approved?.[artifact];
 const stories=plan?.artifacts?.[artifact]?.[version-1]?.data?.stories??[];
 const selected=new Set(stories.map(story=>tracker.items[story.id]?.externalId).filter(Boolean));
 let held;
 for(const item of inventory.data.filter(work=>String(work.status)===from&&selected.has(work.externalId))){
  try{
   await lifecycle.executionStory(db,feature,{connectionId:tracker.connectionId,externalId:item.externalId,revision:item.revision},
    {verifyPublication,pending:true});
  }catch(error){held=error;continue;}
  return lifecycle.resume(db,feature.id,{integrationConnectionId:tracker.connectionId,externalId:item.externalId,expectedRevision:item.revision},
   {verifyPublication,pending:true});
 }
 if(held)throw held;
}

function qaJob(intent,head,model,first){
 const source=intent.job;
 const suite=assessment.regression(intent);
 const stage=first?'qa_stage_two':'qa_stage_one';
 return {schema_version:'1.0',idempotency_key:source.work_package.id+':'+stage+':'+(intent.integration.qa.generation||1)+':'+head+(first?':blind':''),
  job_type:stage,execution_mode:'qa',sandbox_profile:'local_only',work_package:source.work_package,
  repository:source.repository,policy:{allowed_providers:['ollama'],cloud_authorized:false,max_attempts:1,max_duration_seconds:120,max_cost_usd:0},
  ...(!first?{model}:{}),inputs:first?{commit_sha:head,qa_pass:'blind',test_bundle_hash:first.test_bundle_hash,
   test_output_id:first.test_output_id,cycle:1}:{commit_sha:head,test_context:'Verify the approved integration criteria against this exact head.'},
  ...(source.design_reference?{design_reference:source.design_reference}:{}),
  correlation:{...Object.fromEntries(['integration_work','gate1','foundation_epoch','foundation_kind','foundation_valid_until',
    'shared_foundation_revision'].filter(key=>source.correlation[key]).map(key=>[key,source.correlation[key]])),
    ...(!first&&suite?{qa_regression_author:suite.author,qa_regression_bundle:suite.bundle,qa_regression_execution:suite.execution}:{}),
    integration_execution_key:intent.idempotency_key}};
}

async function runner(method,path,body){
 const settings=require('../runtime.cjs').current();
 if(!settings.runnerToken)throw Error('Configure Runner before scheduling independent QA.');
 const response=await fetch(settings.runnerUrl+path,{method,redirect:'error',timeoutMs:15000,idleTimeoutMs:15000,
  headers:{Authorization:'Bearer '+settings.runnerToken,'Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{})});
 if(!response.ok)throw Error('Runner did not confirm the scheduled QA operation.');
 return response.json();
}

async function scheduleQA(db,feature,actor,{lookup=require('../execution.cjs').integrationResult,request=runner,
 manager=integration,policy,save=require('../journey.cjs').save}={}){
 const scoped=storage.getStore()?.integrationManager?.manager;
 if(manager===integration&&scoped?.runQA)manager=scoped;
 const assignment=feature.content.settings?.agentModels?.qa_stage_one;
 const model=typeof assignment==='string'?assignment:assignment?.model;

 let failure;
 for(const intent of Object.values(feature.content.jobs??{})){
  const integration=intent.integration,work=intent.job?.work_package?.id;
  if(!integration||integration.successor||!intent.job?.correlation||
     feature.content.approvals?.[intent.gate1]?.status!=='approved')continue;
  try{
   const result=await lookup(db,feature,intent.idempotency_key);
   const receipt=result.receipt;
   if(result.state!=='succeeded'||!receipt?.prId||!(/^[a-f0-9]{40}$/.test(receipt.headSha??'')))continue;
   const merged=feature.content.merges?.[work];
   if(merged){
    const proof=result.data?.delivery;
    if(merged.proof?.verified&&proof?.verified&&proof.sha===merged.sha&&proof.head===merged.proof.head&&
       proof.prId===merged.proof.prId&&proof.tree===merged.proof.tree){
     const status=require('./delivery-proof.cjs').postMerge(proof.checks,feature.content.settings?.postMergeChecks);
     if(status!==merged.postMerge){
      (merged.history??=[]).push({status:merged.postMerge,checks:merged.proof.checks,at:new Date().toISOString()});
      merged.postMerge=status;
      merged.proof=proof;
      if(feature.content.merge?.gate===merged.gate)feature.content.merge=merged;
      merged.action=status==='passed'?null:'Investigate merged revision and open a follow-up correction';
      await save(db,feature,actor,'Post-merge verification changed',{work,status,sha:merged.sha});
     }
    }
    continue;
   }
   if(result.data?.delivery?.merged){
    if(integration.qa&&!integration.qa.providerMerged){
     integration.qa.providerMerged=true;
     await save(db,feature,actor,'Provider reports merge pending confirmation',{work});
    }
    continue;
   }
   const previous=integration.qa;
   const pinned=previous?.prId??integration.receipt?.prId;
   if(pinned&&pinned!==receipt.prId)continue;
   if(previous&&previous.head!==receipt.headSha){
    // A versioned save fences any older poll before a new job can be offered.
    const at=new Date().toISOString();
    (integration.qaHistory??=[]).push({...previous,supersededAt:at});
    for(const approval of Object.values(feature.content.approvals)){
     if(approval.gate==='gate2'&&approval.wp===work&&approval.status==='approved'){
      approval.status='invalidated';
      approval.invalidatedAt=at;
      approval.reason='Pull request head changed';
     }
    }
    integration.qa={startedAt:at,head:receipt.headSha,prId:receipt.prId,generation:(previous.generation||1)+1};
    await save(db,feature,actor,'Superseded QA for the previous pull request head',
     {work,prId:receipt.prId,previous:previous.head,head:receipt.headSha});
   }
   const qa=integration.qa??={startedAt:new Date().toISOString(),head:receipt.headSha,prId:receipt.prId,generation:1};
   if(result.data?.draft)continue;
   const ci=assessment.ci(result.data?.checks,feature.content.settings?.requiredChecks);
   if(qa.evidence){
    const conflict=Boolean(result.data?.delivery?.conflict||result.data?.delivery?.drift);
    const changed=qa.ci!==ci||Boolean(qa.conflict)!==conflict;
    qa.conflict=conflict;
    qa.ci=ci;
    if(!conflict&&manager.runQA&&(!qa.assessment||qa.assessment.status==='pending')){
     const next=await assessment.assess(manager,intent,feature.id,undefined,policy,feature.parent_project_id);
     const latest=await lookup(db,feature,intent.idempotency_key);
     if(latest.state!=='succeeded'||latest.data?.draft||latest.data?.delivery?.merged||latest.receipt?.headSha!==qa.head||latest.receipt.prId!==receipt.prId)continue;
     if(hash(next)!==hash(qa.assessment??{})){
      qa.assessment=next;
      await save(db,feature,actor,'Independent QA assessment',{work,status:next.status});
      continue;
     }
    }
    // A confirmed defect that slipped through passing tests is itself a coverage gap.
    // The revision remains blocked. A replay cannot replace independent approval.
    const failed=qa.assessment?.status==='failed';
    if(!conflict&&manager.reserveIndependent&&manager.runQA&&
       (failed||qa.assessment?.status==='human review required'&&(qa.gaps?.length||qa.quality?.length))&&
       qa.assessment.results?.some(r=>r.executor?.provider==='executor.opencode')&&
       (!qa.supplemental||qa.supplemental.status==='pending')){
     // Finish independent reproduction before author registration supersedes the original suite.
     let extra=await assessment.assess(manager,intent,feature.id,failed?['defect']:['author'],policy,feature.parent_project_id);
     if(failed&&extra.status!=='pending')
      extra=await assessment.assess(manager,intent,feature.id,['defect','author'],policy,feature.parent_project_id);
     const latest=await lookup(db,feature,intent.idempotency_key);
     if(latest.state!=='succeeded'||latest.data?.draft||latest.data?.delivery?.merged||latest.data?.delivery?.conflict||
        latest.data?.delivery?.drift||latest.receipt?.headSha!==qa.head||latest.receipt.prId!==receipt.prId)continue;
     if(extra.results.some(r=>r.session&&qa.assessment.results.some(old=>old.session===r.session)))throw Error('QA session reused');
     if(hash(extra)!==hash(qa.supplemental??{})){
      qa.supplemental=extra;
      await save(db,feature,actor,'Supplemental QA investigation',{work,status:extra.status,head:qa.head});
      continue;
     }
    }
    if(changed)await save(db,feature,actor,'Updated CI evidence',{work,ci});
    continue;
   }
   qa.ci=ci;
   if(!model||assignment?.key_id)continue;
   async function noteFailure(observed,phase){
    if(!['finished','failed','cancelled'].includes(observed.state)||qa.failedPhase===phase)return;
    qa.failedPhase=phase;
    assessment.collect(qa,observed.result);
    if(Array.isArray(observed.result?.criteria))qa.findings=observed.result.criteria
     .filter(row=>['fail','not_verifiable'].includes(row.verdict)&&intent.job.work_package.acceptance_criteria.some(c=>c.id===row.id))
     .slice(0,20).map(row=>({criterion:row.id,verdict:row.verdict,
      tests:(Array.isArray(row.test_ids)?row.test_ids:[]).filter(id=>typeof id==='string'&&/^[a-zA-Z0-9._/-]{1,150}$/.test(id)).slice(0,5)}));
    if(/^[a-z_]{1,64}$/.test(observed.result?.outcome??''))qa.failureOutcome=observed.result.outcome;
    qa.failure=observed.result?.outcome==='tests_failed'?'failed':
     observed.result?.outcome==='coverage_unverified'?'not verifiable':'infrastructure failure';
    await save(db,feature,actor,'QA requires a corrective commit',{work,head:qa.head,phase});
   }
   let phase='stageOne',first;
   if(qa.stageOne?.jobId){
    const observed=await request('GET','/v1/jobs/'+qa.stageOne.jobId);
    if(observed.work_package_id!==work)continue;
    if(observed.state!=='finished'){await noteFailure(observed,'stageOne');continue;}
    first=observed.result;
    if(first?.outcome!=='success'||first.commit_sha!==qa.head||!first.report_id||!first.test_bundle_hash||!first.test_output_id){await noteFailure(observed,'stageOne');continue;}
    phase='blind';
   }
   if(qa[phase]?.jobId){
    if(phase==='blind'&&!qa.evidence){
     const observed=await request('GET','/v1/jobs/'+qa.blind.jobId);
     const blind=observed.result;
     if(observed.work_package_id===intent.job.work_package.id&&observed.state==='finished'&&blind?.outcome==='success'&&
        blind.commit_sha===qa.head&&blind.test_bundle_hash===first.test_bundle_hash&&blind.report_id&&blind.test_output_id){
      // A result may have completed while a newer commit was being pushed.
      const latest=await lookup(db,feature,intent.idempotency_key);
      if(latest.state!=='succeeded'||latest.data?.draft||latest.data?.delivery?.merged||latest.receipt?.headSha!==qa.head||latest.receipt.prId!==receipt.prId)continue;
      delete qa.failedPhase;
      assessment.collect(qa,first);
      qa.criteria=blind.criteria;
      if(manager.runQA)qa.assessment={status:'pending'};
      qa.evidence={bundleHash:blind.test_bundle_hash,stage_one_report_id:first.report_id,
       blind_report_id:blind.report_id,test_output_id:blind.test_output_id};
      await save(db,feature,actor,'Retained independent integration QA references',{head:qa.head});
     }else if(observed.work_package_id===work)await noteFailure(observed,'blind');
    }
    continue;
   }
   if(!qa[phase]){
    qa[phase]={request:qaJob(intent,qa.head,model,first)};
    await save(db,feature,actor,'Reserved integration QA phase',{head:qa.head,phase});
   }
   const response=await request('POST','/v1/jobs',qa[phase].request);
   if(!/^job_[a-f0-9]{32}$/.test(response.job_id??''))throw Error('Runner QA job identity did not verify.');
   qa[phase].jobId=response.job_id;
   await save(db,feature,actor,'Scheduled integration QA phase',{head:qa.head,phase,jobId:response.job_id});
  }catch(error){
   // Never continue writing a stale snapshot after a failed save.
   if(error.message==='The project changed. Reload before continuing.')throw error;
   failure??=error;
  }
 }
 if(failure)throw failure;
}

// Several roles may concurrently observe one PR. Queue fresh reads per
// execution so they do not contend for the Manager's observation lock.
const observations=new Map();
async function qaAuthority(db,manager,job){
 const key=JSON.stringify([job?.work_package?.project_id,job?.correlation?.integration_execution_key]);
 const prior=observations.get(key)??Promise.resolve();
 const read=prior.catch(()=>{}).then(()=>readAuthority(db,manager,job));
 observations.set(key,read);
 try{return await read;}finally{if(observations.get(key)===read)observations.delete(key);}
}
async function readAuthority(db,manager,job,retries=4){
 const featureId=job?.work_package?.project_id;
 if(typeof featureId!=='string'||!/^[a-f0-9-]{36}$/.test(featureId))return false;
 const {rows:[feature]}=await db.query(`SELECT f.*,c.state AS control_state FROM pm_workspace.features f
  LEFT JOIN pm_workspace.execution_controls c ON c.project=f.id WHERE f.id=$1`,[featureId]);
 if(!feature||feature.content.liveExecutionAuto?.enabled!==true||['aborted','paused'].includes(feature.control_state))return false;
 const key=job.correlation?.integration_execution_key;
 if(typeof key!=='string'||!Object.hasOwn(feature.content.jobs??{},key))return false;
 const intent=feature.content.jobs[key];
 const qa=intent.integration?.qa;
 const request=job.job_type==='qa_stage_one'?qa?.stageOne?.request:job.job_type==='qa_stage_two'?qa?.blind?.request:undefined;
 if(intent.integration?.successor||!request||hash(request)!==hash(job)||feature.content.approvals?.[intent.gate1]?.status!=='approved')return false;
 const observed=await withAutomaticScope(db,manager,featureId,()=>require('../execution.cjs').integrationResult(db,feature,key));
 // Manager returns pending on concurrent reads of the same operation. Never
 // reuse an earlier observation. Recheck the whole authority on a bounded retry.
 if(observed.state==='pending'&&retries>0){
  await new Promise(resolve=>setTimeout(resolve,40*(5-retries)));
  return readAuthority(db,manager,job,retries-1);
 }
 return !observed.data?.delivery?.drift&&!observed.data?.delivery?.conflict&&observed.state==='succeeded'&&!observed.data?.draft&&!observed.data?.delivery?.merged&&!observed.data?.merge&&Boolean(observed.receipt?.prId)&&(!qa.prId||qa.prId===observed.receipt.prId)&&observed.receipt.headSha===qa.head;
}

function qualifications(content){
 const approvals=content.approvals??{};
 return Object.values(content.jobs??{}).filter(intent=>intent.integration&&!intent.integration.successor&&intent.job?.correlation).map(intent=>{
  const {id,title}=intent.job.work_package;
  const qa=intent.integration.qa;
  const approved=Object.values(approvals).some(gate=>gate.gate==='gate2'&&gate.wp===id&&
   gate.status==='approved'&&gate.head_sha===qa?.head&&gate.bundle_hash===qa?.evidence?.bundleHash);
  const state=content.merges?.[id]?'Merged':approvals[intent.gate1]?.status!=='approved'?'Review execution approval':
   !content.liveExecutionAuto?.enabled?'Enable automatic execution to resume QA':
   !qa?'Waiting for a verified pull request':qa.failedPhase?'QA failed. Push a corrective commit':
   qa.providerMerged?'Provider merge awaiting confirmation':
   qa.conflict?'Resolve integration conflict or drift':
   qa.ci==='failed'?'CI failed':
   content.settings?.requiredChecks?.length&&qa.ci!=='passed'?'Required CI pending':
   qa.assessment&&qa.assessment.status!=='passed'?'Independent QA '+qa.assessment.status:
   approved?'Approved for this revision':qa.evidence?'Ready for human review':
   qa.blind?'Independent QA pending':'Stage 1 QA pending';
  return {id,title,state,canRecord:approved&&!content.merges?.[id],report:assessment.summary(intent,content.merges?.[id],approved),head:qa?.head,prId:qa?.prId,reviewable:state==='Ready for human review'};
 });
}

module.exports={qualifications,withAutomaticScope,groom,scheduleQA,qaAuthority};
