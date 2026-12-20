const {fetch}=require('./http-client.cjs');
const {hash,clean,diagnosticMessage}=require('./services.cjs');
const {save}=require('./journey.cjs');

function ownedWorkPackage(p,wp){
  const items=Object.values(p.content.items||{});
  const links=[...(p.content.packageLinks||[]),...(p.linkedPackages||[])];
  return items.find(item=>String(item.id)===wp)||links.find(item=>String(item.wp_id||item.id)===wp);
}

function publishedStory(p,wp){
  for(const epic of p.content.structure?.epics||[]){
    for(const story of epic.stories||[]){
      const published=p.content.items?.[story.key];
      if(published&&String(published.id)===wp)return {...story,published};
    }
  }
  return null;
}

function frozenCriteria(owned,story){
  const fromOwned=Array.isArray(owned.acceptance_criteria)?owned.acceptance_criteria:null;
  const fromStory=Array.isArray(story?.criteria)?story.criteria.map((text,i)=>({id:'AC-'+String(i+1),text:String(text)})):null;
  const raw=fromOwned?.length?fromOwned:fromStory;
  if(!raw?.length||raw.some(c=>!c?.id||!(c.text||c)))throw Error('The owned story has no frozen acceptance criteria.');
  const stored=raw.map((c,i)=>({id:clean(String(c.id||('AC-'+(i+1))),'criterion id',120),text:clean(String(c.text||c),'criterion',8192)}));
  const unique=new Set(stored.map(c=>c.id));
  if(unique.size!==stored.length)throw Error('Acceptance criteria ids must be unique.');
  return stored;
}

function openProjectId(p){
  const id=p.content.openProject?.id??p.content.settings?.openProjectId;
  if(!Number.isInteger(Number(id))||Number(id)<1)throw Error('Link an OpenProject project in Foundation before Gate 1.');
  return String(id);
}

function reviewer(identity,body){
  if(body?.actor&&identity?.login&&body.actor!==identity.login)throw Error('Gate 1 reviewer must match the signed-in account.');
  if(identity?.require_login&&!identity.login)throw Error('Sign in to approve Gate 1.');
  return identity?.login||(typeof body?.actor==='string'&&body.actor.trim()?clean(body.actor,'reviewer',80):'local operator');
}

function recordGate1(p,body,identity,qualified,previous){
  const actor=reviewer(identity,body);
  const rationale=typeof body.rationale==='string'?body.rationale.slice(0,2000):'';
  const wp=String(body.work_package_id||'');
  if(!qualified&&!/^[1-9][0-9]*$/.test(wp)||qualified&&qualified.id!==wp)throw Error('Work package id required.');
  const owned=qualified||ownedWorkPackage(p,wp);
  if(!owned)throw Error('Gate 1 requires a project-owned work package.');
  const story=publishedStory(p,wp);
  const settings=p.content.settings||{};
  if(body.repository){
    const repo=body.repository;
    if((repo.repository_id&&repo.repository_id!==settings.repositoryId)||
      (repo.base_branch&&repo.base_branch!==(settings.baseBranch||'main'))||
      (repo.base_sha&&repo.base_sha.toLowerCase()!==String(settings.baseSha||'').toLowerCase())){
      throw Error('Repository inputs must match the approved project Settings.');
    }
  }
  const storyRevision=String(owned.revision||owned.lockVersion||story?.key||'');
  if(!storyRevision)throw Error('The owned story has no revision to freeze.');
  if(body.story_revision&&String(body.story_revision)!==storyRevision){
    throw Error('Story revision does not match the owned work package.');
  }
  const stored=frozenCriteria(owned,story);
  if(Array.isArray(body.acceptance_criteria)&&body.acceptance_criteria.length){
    const offered=body.acceptance_criteria.map(c=>({id:String(c.id),text:String(c.text)}));
    if(hash(JSON.stringify(offered))!==hash(JSON.stringify(stored))){
      throw Error('Submitted criteria do not match the frozen story.');
    }
  }
  const repository_id=settings.repositoryId;
  const base_branch=settings.baseBranch||'main';
  const base_sha=String(settings.baseSha||'').toLowerCase();
  if(!repository_id||!base_sha||!base_branch)throw Error('Set the project repository id, base branch and SHA in Settings.');
  if(!/^[A-Za-z0-9_-]+$/.test(repository_id))throw Error('Invalid repository id.');
  if(!/^[0-9a-f]{40}$/.test(base_sha)&&!/^[0-9a-f]{64}$/.test(base_sha))throw Error('Exact base SHA required.');
  const criteria_hash=hash(JSON.stringify(stored));
  const id='gate1:'+wp+':'+storyRevision+(previous?':continue:'+previous.integration.receipt.providerOperationId:'');
  if(previous){
    const original=p.content.approvals?.[previous.gate1];
    if(original?.status!==(body.repairHead?'approved':'revoked')||original.wp!==wp||original.storyRevision!==storyRevision||
       original.base_sha!==base_sha||original.repository_id!==repository_id||original.base_branch!==base_branch||
       original.criteria_hash!==criteria_hash)
      throw Error('The interrupted work no longer matches this assignment.');
  }
  p.content.approvals??={};
  const prior=p.content.approvals[id];
  if(prior){
    if(prior.status!=='approved')throw Error('Execution approval was withdrawn. Review a new story revision.');
    if(prior.criteria_hash!==criteria_hash||prior.repository_id!==repository_id||prior.base_sha!==base_sha||prior.base_branch!==base_branch||prior.actor!==actor){
      throw Error('Gate 1 identity conflict. Changed project, revision, criteria, branch or repository cannot reuse this approval.');
    }
    return prior;
  }
  const record={id,gate:'gate1',status:'approved',actor,rationale,wp,storyRevision,criteria:stored,criteria_hash,
    repository_id,base_sha,base_branch,branch:'pm/'+wp+'/'+storyRevision,title:owned.title||story?.title||wp,
    at:new Date().toISOString()};
  if(previous){
    if(body.repairHead){
      const qa=previous.integration.qa;
      const independent=!qa.failedPhase;
      if(!require('./integrations/qa-assessment.cjs').repairable(previous)||qa.head!==body.repairHead||
         independent&&qa.assessment.scope.project!==p.parent_project_id)throw Error('Select the current failed QA cycle.');
      const findings=independent?qa.assessment.remediation.findings.filter(f=>f.kind==='defect'&&f.verification==='confirmed')
        .slice(0,10).map(f=>({criterion:f.requirement,verdict:'fail',evidence:f.evidence,reproduce:f.reproduce,correction:f.correction})):qa.findings;
      record.remediation={head:qa.head,prId:qa.prId,phase:qa.failedPhase??'independent',outcome:qa.failureOutcome??'failed',
        findings,job:qa[qa.failedPhase??'blind']?.jobId,attempt:previous.integration.receipt.providerOperationId};
      record.regressionSuite=require('./integrations/qa-assessment.cjs').regression(previous);
      p.content.approvals[previous.gate1].status='superseded';
    }else{
      record.continueFrom=previous.integration.receipt.providerOperationId;
      if(previous.job.inputs.remediation)record.remediation=previous.job.inputs.remediation;
      if(previous.integration.regressionSuite)record.regressionSuite=previous.integration.regressionSuite;
    }
    record.previousApproval=previous.gate1;
    previous.integration.successor=id;
  }
  p.content.approvals[id]=record;
  return record;
}

function developJob(approval,extra={}){
  if(!approval||approval.gate!=='gate1'||approval.status!=='approved')throw Error('Gate 1 approval is required before development.');
  const criteria=approval.criteria;
  if(!criteria?.length)throw Error('Frozen acceptance criteria are required.');
  if(!extra.project_id)throw Error('OpenProject project id required.');
  return {
    ...(extra.model?{model:typeof extra.model==='string'?extra.model:extra.model.model,...(extra.model.key_id?{key_id:extra.model.key_id}:{})}:{}),
    schema_version:'1.0',
    idempotency_key:approval.continueFrom?'continue:'+approval.continueFrom:approval.remediation?'repair:'+approval.remediation.attempt:approval.wp+':develop:'+approval.storyRevision+':'+approval.base_sha,
    job_type:'develop',
    execution_mode:'automated_development',
    sandbox_profile:'local_only',
    work_package:{id:approval.wp,project_id:String(extra.project_id||''),title:extra.title||approval.title||approval.wp,
      description:extra.description||'',acceptance_criteria:criteria},
    repository:{repository_id:approval.repository_id,base_branch:approval.base_branch,base_sha:approval.base_sha},
    inputs:{job_branch:approval.branch,story_revision:approval.storyRevision,...(approval.remediation?{remediation:approval.remediation}:{})},
    policy:{allowed_providers:[extra.model?.key_id?'openai_compatible':'ollama'],cloud_authorized:!!extra.model?.key_id,max_attempts:extra.model?.key_id?1:3,max_duration_seconds:120,max_cost_usd:0},
    correlation:{...(approval.continueFrom?{continue_from:approval.continueFrom}:{}),gate1:approval.id,story_revision:approval.storyRevision,job_branch:approval.branch,
      ...(approval.at?{triggered_at:approval.at}:{})},
  };
}

function findJob(p,key){
  return Object.values(p.content.jobs||{}).find(job=>job.idempotency_key===key||job.job_id===key);
}

async function submitDevelop(job){
  const cfg=require('./runtime.cjs').current();
  if(!cfg.runnerToken)throw Error('Set the Runner token in Application Settings before Gate 1.');
  const r=await fetch(cfg.runnerUrl+'/v1/jobs',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+cfg.runnerToken,...require('./tracing.cjs').headers()},
    body:JSON.stringify(job),redirect:'error'});
  const data=await r.json().catch(()=>({}));
  if(!r.ok)throw Error(typeof data.detail==='string'?data.detail:(data.error||('Runner returned '+r.status)));
  if(!data.job_id)throw Error('Runner did not confirm the job identity');
  return data;
}

async function authorizeAndDispatch(db,p,body,identity,options={}){
  const settings=await require('./integrations/index.cjs').executionSettings(p.id);
  let destination;
  if(!settings&&body.executorSelection?.provider&&body.executorSelection.provider!=='native')throw Error('Integration Manager unavailable.');
  if(settings){
    const selection=body.executorSelection??{connectionId:body.integrationConnectionId};
    destination=require('./integrations/executor-policy.cjs').resolve(settings.execution,settings.connections,
      selection,p.content.settings?.agentModels?.develop);
    if(destination.provider==='executor.opencode'){
      const config=require('./runtime.cjs').current();
      const pin=require('./integrations/local-inference.cjs').binding(config,destination.model);
      if((selection.localRuntime||pin.runtime==='llama.cpp')&&!require('node:util').isDeepStrictEqual(pin,selection.localRuntime))
        throw Error('Review the current local model and runtime before Gate 1.');
    }
    if(body.executorSelection&&Object.keys(destination).some(k=>destination[k]!==selection[k])||
       body.integrationConnectionId&&body.integrationConnectionId!==destination.connectionId||
       !body.executorSelection&&!body.integrationConnectionId&&destination.provider!=='native')
      throw Error('Review the current executor and model before Gate 1.');
    if(destination.provider==='executor.opencode'&&selection.localRuntime)destination.localRuntime=selection.localRuntime;
    body={...body,integrationConnectionId:destination.provider==='native'?undefined:destination.connectionId};
  }
  let previous;
  if(body.continueKey!==undefined){
    previous=Object.hasOwn(p.content.jobs??{},body.continueKey)?p.content.jobs[body.continueKey]:null;
    if(!destination||['native','executor.github-copilot'].includes(destination.provider)||
       !previous?.integration?.worktree||previous.integration.successor||
       !body.repairHead&&(previous.state!=='cancelled'||previous.integration.publication||previous.integration.receipt?.prId)||
       !/^[a-f0-9-]{36}$/.test(previous.integration.receipt?.providerOperationId??''))
      throw Error('Select a confirmed stopped assignment and a verified CLI.');
    if(body.repairHead){
      const qa=previous.integration.qa;
      if(!require('./integrations/qa-assessment.cjs').repairable(previous)||qa.head!==body.repairHead||p.content.merges?.[previous.job.work_package.id])
        throw Error('Select the current failed QA cycle.');
      const observed=await integrationResult(db,p,body.continueKey);
      if(observed.state!=='succeeded'||observed.receipt?.headSha!==qa.head||observed.receipt?.prId!==qa.prId||
         observed.data?.merge||observed.data?.draft||observed.data?.delivery?.merged||observed.data?.delivery?.conflict||observed.data?.delivery?.drift)
        throw Error('The failed pull request revision changed. Refresh qualification.');
    }
  }
  if(p.content.integrationTracker?.connectionId){
    if(!body.integrationConnectionId||!body.integrationWork)throw Error('Select the connection-qualified story and executor.');
    if(p.content.bootstrap?.runId||p.content.foundationExecution)throw Error('Foundation execution requires an approved native Foundation package.');
    const selected=await require('./integrations/lifecycle.cjs').executionStory(db,p,body.integrationWork,options);
    if(body.executorSelection&&body.contextHash!==hash(JSON.stringify(selected)))
      throw Error('Approved assignment context changed. Refresh before approving.');
    if(selected.context.length>12000)throw Error('Approved tracker context exceeds the managed brief limit.');
    require('./ux-delivery/readiness.cjs').assert(p,selected.id,'coding');
    if(p.content.uxDelivery?.stories?.[selected.id]?.designReference)
      throw Error('The qualified story requires a Runner visual QA binding for its approved design.');
    const record=recordGate1(p,{...body,work_package_id:selected.id,story_revision:selected.revision},identity,selected,previous);
    if(record.status!=='approved')throw Error('The execution approval was revoked.');
    const job=developJob(record,{project_id:p.id,title:record.title,description:selected.description,model:p.content.settings?.agentModels?.develop});
    if(destination?.provider!=='executor.github-copilot')
      job.inputs.execution_context=JSON.stringify({...JSON.parse(selected.context),guidance:p.sharedGuidance?.text});
    job.correlation.integration_work=JSON.stringify(selected.identity);
    const existing=findJob(p,job.idempotency_key);
    if(existing&&existing.integration?.connectionId!==body.integrationConnectionId)
      throw Error('Continue execution through the original approved destination.');
    return dispatchIntegration(db,p,body.integrationConnectionId,record,job,existing,destination);
  }
  require('./ux-delivery/readiness.cjs').assert(p,body.work_package_id,'coding');
  require('./ux-delivery/handoff.cjs').bindStory(p,body.work_package_id);
  const design=p.content.uxDelivery?.stories?.[String(body.work_package_id)]?.designReference;
  if(design)await require('./design-references/store.cjs').resolve(db,p,String(body.work_package_id),design);
  const queue=await require('./delivery-queue.cjs').load(db,p);
  const queuedStory=queue.stories.find(story=>story.id===String(body.work_package_id));
  if(!queuedStory||queuedStory.blockers?.length||!['ready','in_progress'].includes(queuedStory.state))throw Error(queuedStory?.blockers.join('; ')||'This story is not ready for implementation.');
  const architecture=await require('./bootstrap/readiness.cjs').admission(db,p,body.work_package_id);
  if(p.content.bootstrap?.runId||p.content.foundationExecution){
    const item=await bootstrapStory(db,p,body.work_package_id);
    if(String(body.story_revision)!==item.revision)throw Error('Review the current story revision before Gate 1.');
    p.content.items??={};const key=Object.keys(p.content.items).find(key=>String(p.content.items[key]?.id)===String(item.id));p.content.items[key||('bootstrap:'+item.id)]=item;
  }
  const priorApproval=p.content.approvals?.['gate1:'+body.work_package_id+':'+body.story_revision];
  if(priorApproval&&(priorApproval.sharedFoundation?.evidenceRevision??null)!==(p.sharedFoundationAdmission?.evidenceRevision??null))
    throw Error('Shared Foundation evidence changed. Review a new story revision before dispatch.');
  if(priorApproval&&priorApproval.projectFoundationProof!==p.projectFoundationProof)
    throw Error('Foundation evidence changed. Review a new story revision before Gate 1.');
  const record=recordGate1(p,body,identity);
  if(record.status!=='approved')throw Error('The execution approval was revoked.');
  if(p.projectFoundationProof)record.projectFoundationProof=p.projectFoundationProof;
  const revalidate=async()=>{
    if(!record.projectFoundationProof)return;
    await require('./bootstrap/readiness.cjs').admission(db,p,record.wp,{gate1:record.id,
      base:record.base_sha,baseBranch:record.base_branch,repositoryId:record.repository_id,requireExecutionApproval:true});
    if(record.projectFoundationProof!==p.projectFoundationProof)throw Error('Review the changed Foundation prerequisites before dispatch.');
  };
  if(p.sharedFoundationAdmission)record.sharedFoundation=p.sharedFoundationAdmission;
  if(record.design_reference?.bundleHash!==(design?.bundleHash)&&record.design_reference!==undefined)
    throw Error('The Gate 1 design baseline changed. Review a new story revision before dispatch.');
  if(design&&!record.design_reference&&findJob(p,record.wp+':develop:'+record.storyRevision+':'+record.base_sha))
    throw Error('An earlier job has no matching design baseline. Review a new story revision.');
  if(design)record.design_reference={...design};
  const job=developJob(record,{project_id:openProjectId(p),title:record.title,description:ownedWorkPackage(p,String(body.work_package_id))?.description,model:p.content.settings?.agentModels?.develop});
  if(design)job.design_reference=design;
  if(job.key_id)job.model_binding=require('./model-bindings.cjs').identity(await require('./model-bindings.cjs').resolve(db,require('./runtime.cjs').current(),p.id,'develop'));
  if(p.sharedFoundationAdmission)job.correlation.shared_foundation_revision=p.sharedFoundationAdmission.evidenceRevision;
  if(p.foundationAdmission){job.correlation.foundation_epoch=String(p.foundationAdmission.runnerEpoch);job.correlation.foundation_kind=p.foundationAdmission.kind;if(p.foundationAdmission.validUntil!==undefined)job.correlation.foundation_valid_until=String(p.foundationAdmission.validUntil);}
  p.content.jobs??={};
  const existing=findJob(p,job.idempotency_key);
  const scope=require('./feature-tracker-scope.cjs'),binding=await scope.parentBinding(db,p.id);
  if(binding){
    await scope.assertOwned(db,p.id,record.wp);
    await require('./project-hierarchy.cjs').assertRunnerOwnership(db,p.id,job.work_package.project_id,[job.repository.repository_id]);
    if(existing?.job&&(existing.job.work_package?.project_id!==job.work_package.project_id||
       existing.job.work_package?.id!==job.work_package.id||existing.job.repository?.repository_id!==job.repository.repository_id))
      throw Error('The original dispatch no longer matches this Feature. Reconcile the recorded job.');
    job.correlation.feature_id=p.id;
    if(!scope.matchesRecordedBinding(existing,p.id,binding,job.repository.repository_id))
      throw Error('The original dispatch has a stale Feature binding. Reconcile the recorded job.');
    job.correlation.binding_revision=binding.bindingRevision;
  }
  if(existing?.integration||body.integrationConnectionId){
    if(existing&&existing.integration?.connectionId!==body.integrationConnectionId)
      throw Error('Continue execution through the original approved destination.');
    if(!existing&&destination?.provider!=='executor.github-copilot'){
      await options.verifyTaskResolutions?.(p.id,Number(record.wp));
      const tasks=await require('./grooming-tasks.cjs').snapshot({
        tracker:require('./planning-v2/publication.cjs').client({featureId:p.id}),
        workPackageId:Number(record.wp),projectId:Number(openProjectId(p))});
      if(tasks.plan_hash){
        if(JSON.stringify(tasks.criteria.map(c=>c.text))!==JSON.stringify(record.criteria.map(c=>c.text)))
          throw Error('Technical tasks no longer match the approved criteria.');
        job.work_package.description=tasks.story_description;
      }
      const context=JSON.stringify({guidance:p.sharedGuidance?.text,tasks:tasks.tasks,taskRevision:tasks.plan_hash,
        architecture:architecture?.context,manifest:architecture?.manifestHash,dependencies:queuedStory.dependencies,
        requirements:queuedStory.requirements?.map(ref=>typeof ref==='string'?ref:ref.title),
        designBundle:design?.bundleHash});
      if(context.length>12000)throw Error('Approved references exceed the managed brief limit.');
      job.inputs.execution_context=context;
    }
    await revalidate();
    return dispatchIntegration(db,p,body.integrationConnectionId,record,job,existing,destination);
  }
  if(existing?.job_id&&existing.state!=='dispatch_failed'){
    await revalidate();
    await persist(db,p,record.actor,'Replayed Gate 1 develop dispatch',{job_id:existing.job_id,idempotency_key:job.idempotency_key,duplicate:true});
    return {record,submitted:existing,replay:true};
  }
  const intent=existing?.job?existing:{idempotency_key:job.idempotency_key,state:'dispatch_pending',gate1:record.id,job};
  p.content.jobs[job.idempotency_key]=intent;
  if(intent.state!=='dispatch_failed'){
    await persist(db,p,record.actor,'Recorded Gate 1 approval',{...record,idempotency_key:job.idempotency_key});
  }
  try{
    await revalidate();
    const submitted=await submitDevelop(intent.job);
    delete p.content.jobs[job.idempotency_key];
    p.content.jobs[submitted.job_id]={...submitted,...(binding?{tracker_project_id:binding.trackerProjectId}:{}),idempotency_key:job.idempotency_key,gate1:record.id,state:submitted.state||'queued'};
    await persist(db,p,record.actor,'Submitted develop job',{job_id:submitted.job_id,idempotency_key:job.idempotency_key,duplicate:submitted.duplicate===true});
    return {record,submitted:p.content.jobs[submitted.job_id],replay:submitted.duplicate===true};
  }catch(error){
    const message=diagnosticMessage(error);
    p.content.jobs[job.idempotency_key]={...intent,state:'dispatch_failed',error:message};
    await persist(db,p,record.actor,'Develop dispatch failed',{idempotency_key:job.idempotency_key,error:message});
    throw error;
  }
}

async function dispatchIntegration(db,p,connectionId,record,job,existing,destination){
  p.content.jobs??={};
  const integration=require('./integrations/index.cjs');
  const connection=await integration.boundConnection(p.id,connectionId);
  if(record.previousApproval){
    const prior=Object.values(p.content.jobs).find(i=>i.gate1===record.previousApproval);
    if(!prior||prior.integration?.successor!==record.id||prior.job.inputs.execution_context!==job.inputs.execution_context||
       prior.job.work_package.description!==job.work_package.description||prior.job.work_package.title!==job.work_package.title||
       prior.job.correlation.integration_work!==job.correlation.integration_work)
      throw Error('Interrupted work requires matching approved context and tracker identity.');
  }
  if(destination){
    if(destination.provider!==connection.providerId||existing?.integration?.destination&&
       Object.keys(destination).some(k=>!require('node:util').isDeepStrictEqual(destination[k],existing.integration.destination[k])))
      throw Error('The approved executor or model changed.');
    if(!existing){
      record.destination=destination;
      if(destination.model&&['executor.codex','executor.claude-code','executor.antigravity'].includes(destination.provider))
        job.correlation.executor_model=destination.model;
    }
  }
  if(!connection.providerId.startsWith('executor.'))throw Error('Select an executor connection.');
  if(!job.correlation.integration_work){
    await require('./feature-tracker-scope.cjs').assertOwned(db,p.id,record.wp);
    await require('./project-hierarchy.cjs').assertRunnerOwnership(db,p.id,job.work_package.project_id,[job.repository.repository_id]);
  }
  const key=job.idempotency_key;
  if(!existing&&connection.providerId==='executor.opencode'){
    const settings=require('./runtime.cjs').current();
    if(settings.inferenceRuntime==='llama.cpp'||require('./services.cjs').hasModelBroker()){
      if(!require('./services.cjs').hasModelBroker())throw Error('Enable the Workspace model broker for llama.cpp.');
      job.policy.max_duration_seconds=require('./timeout-policy.cjs').seconds('opencode.assignment');
      job.correlation.local_runtime=require('./integrations/local-inference.cjs').binding(settings,job.model);
      if(destination?.localRuntime&&!require('node:util').isDeepStrictEqual(destination.localRuntime,job.correlation.local_runtime))
        throw Error('Local runtime changed after approval.');
    }
  }
  const hosted=connection.providerId==='executor.github-copilot';
  let githubRepository=connection.resources.repository;
  if(!hosted&&!existing){
    const bindings=(await integration.connections(p.id)).filter(binding=>binding.providerId==='tracking.github-issues'&&
      binding.status==='verified'&&binding.resources.repositoryId===job.repository.repository_id);
    if(bindings.length>1)throw Error('Use a single verified GitHub connection for the approved repository.');
    githubRepository=bindings[0]?.resources.repository;
  }
  if(record.remediation&&(!githubRepository||githubRepository!==Object.values(p.content.jobs).find(i=>i.gate1===record.previousApproval)?.integration.githubRepository))
    throw Error('The failed pull request repository changed.');
  const intent=existing??{idempotency_key:key,state:'dispatch_pending',gate1:record.id,job,
    integration:{connectionId,providerId:connection.providerId,githubRepository,destination,
      ...(record.regressionSuite?{regressionSuite:record.regressionSuite}:{}),...(hosted?{}:{worktree:'/work'})}};
  if(!existing){
    p.content.jobs[key]=intent;
    await persist(db,p,record.actor,'Reserved approved integration execution',{gate1:record.id,connectionId});
  }
  const result=await integration.executionOperation(p.id,connectionId,'startRun',integrationGrant(db,key,connectionId),key);
  intent.state=result.state;
  if(result.receipt)intent.integration.receipt=result.receipt;
  await persist(db,p,record.actor,'Observed integration dispatch',{gate1:record.id,state:result.state});
  return {record,submitted:result};
}

function integrationGrant(workDb,key,connectionId){
  return async(scope,db,action)=>{
    const {rows}=await db.query('SELECT content FROM pm_workspace.features WHERE id=$1 AND parent_project_id=$2',
      [scope.featureId,scope.projectId]);
    const content=rows[0]?.content;
    const intent=Object.hasOwn(content?.jobs??{},key)?content.jobs[key]:undefined;
    const approval=content?.approvals?.[intent?.gate1];
    const repository=intent?.job?.repository;
    const repositoryId=repository?.repository_id;
    const reviewable=action==='read'&&['invalidated','revoked'].includes(approval?.status);
    if(intent?.integration?.connectionId!==connectionId||(!reviewable&&approval?.status!=='approved')||
       !repositoryId||approval.repository_id!==repositoryId||approval.base_branch!==repository.base_branch||
       approval.base_sha!==repository.base_sha||approval.branch!==intent.job.inputs.job_branch||
       approval.wp!==intent.job.work_package.id||approval.storyRevision!==intent.job.inputs.story_revision||
       approval.criteria_hash!==hash(JSON.stringify(intent.job.work_package.acceptance_criteria)))return false;
    if(intent.job.correlation?.integration_work){
      if(!await require('./integrations/work-identity.cjs').ownsWorkRepository(db,scope,intent.job))return false;
    }else{
      await require('./project-hierarchy.cjs').assertRunnerOwnership(db,scope.featureId,intent.job.work_package.project_id,[repositoryId]);
      await require('./feature-tracker-scope.cjs').assertOwned(workDb,scope.featureId,approval.wp);
      if(action!=='read'&&content.bootstrap?.workPackages?.[approval.wp]?.sharedFoundation)
        await require('./bootstrap/readiness.cjs').admission(workDb,{id:scope.featureId,content},approval.wp,{base:approval.base_sha,gate1:approval.id});
    }
    return {scope:{...scope,repositoryId,workId:String(intent.job.work_package.id)},job:intent.job,
      publication:action==='publish'?intent.integration.publication:undefined,
      grant:{id:approval.id},githubRepository:intent.integration.githubRepository,worktree:intent.integration.worktree,
      operation:{requestKey:key}};
  };
}

async function registerExecutorBlocker(db,p,key,service){
  const intent=Object.hasOwn(p.content.jobs??{},key)?p.content.jobs[key]:null;
  if(!intent?.integration?.worktree||p.content.approvals?.[intent.gate1]?.status!=='approved')
    throw Error('Select an active assignment.');
  const result=await integrationResult(db,p,key,{statusOnly:true});
  const attempt=result.receipt?.providerOperationId;
  if(result.state!=='pending'||result.data?.status!=='blocked'||!attempt||!result.data.question)
    throw Error('No retained executor question for this assignment.');
  const job=intent.job;
  const question={question:result.data.question,requirement:job.work_package.title,
    reason:'Implementation stopped on '+job.inputs.job_branch+' at revision '+job.inputs.story_revision+
     ' by '+intent.integration.providerId+' (attempt '+attempt+'). Working changes retained for review.'};
  if(job.correlation.integration_work){
    const work=JSON.parse(job.correlation.integration_work);
    return require('./integrations/lifecycle.cjs').register(db,p.id,{...question,
      integrationConnectionId:work.connectionId,externalId:work.externalId});
  }
  const story=Number(job.work_package.id);
  await require('./feature-tracker-scope.cjs').assertOwned(db,p.id,story);
  return service.submit(p.id,{key:'executor:'+attempt,questions:[{...question,story_id:story,
    scope:{system:'development',repository:job.repository.repository_id},attempt_id:attempt}]});
}

async function publishIntegration(db,p,key,head,actor){
  const intent=Object.hasOwn(p.content.jobs??{},key)?p.content.jobs[key]:null;
  const selected=intent?.integration;
  if(!selected?.worktree||!selected.githubRepository||!/^([a-f0-9]{40})$/.test(head)||
     selected.publication&&selected.publication!==head||p.content.approvals?.[intent.gate1]?.status!=='approved')
    throw Error('Review the approved executor branch first.');
  const verified=await integrationResult(db,p,key);
  if(verified.state!=='succeeded'||verified.receipt?.commitSha!==head||verified.receipt?.prId)
    throw Error('A clean verified assignment commit without a pull request is required.');
  selected.publication=head;
  await persist(db,p,actor,'Authorized branch publication',{key,head});
  const result=await require('./integrations/index.cjs').executionOperation(p.id,selected.connectionId,'publishRun',
    integrationGrant(db,key,selected.connectionId),key);
  if(result.receipt)selected.receipt=result.receipt;
  await persist(db,p,actor,'Observed branch publication',{key,head,state:result.state,prId:result.receipt?.prId});
  return result;
}

async function integrationResult(db,p,key,{statusOnly=false}={}){
  const intent=Object.hasOwn(p.content.jobs??{},key)?p.content.jobs[key]:undefined;
  if(!intent?.integration)throw Error('Select an existing integration execution.');
  const {connectionId}=intent.integration;
  const result=await require('./integrations/index.cjs').executionOperation(p.id,connectionId,statusOnly?'getRun':'getResult',integrationGrant(db,key,connectionId));
  // Only a completed, re-read PR observation can supersede the development SHA.
  if(result.state==='succeeded'&&result.receipt?.prId&&result.data?.observedHead){
    return {...result,receipt:{...result.receipt,headSha:result.data.observedHead}};
  }
  return result;
}

async function assertIntegrationHead(db,p,workId,head,merging,gate){
  const attempts=Object.values(p.content.jobs??{}).filter(intent=>intent.integration&&intent.job?.work_package?.id===String(workId));
  // A caller-supplied SHA and report IDs cannot prove the current PR head.
  if(!attempts.length)throw Error('A retained executor attempt with a verifiable pull request is required.');
  attempts.sort((left,right)=>(p.content.approvals?.[left.gate1]?.at??'').localeCompare(p.content.approvals?.[right.gate1]?.at??''));
  const current=attempts.at(-1);
  if(p.content.approvals?.[current.gate1]?.status!=='approved')
    throw Error('The integration execution approval is no longer current.');
  const result=await integrationResult(db,p,current.idempotency_key);
  if(result.state!=='succeeded'||result.data?.draft||!result.receipt?.prId||result.receipt.headSha!==String(head).toLowerCase())
    throw Error('Verify the current pull request head for the approved integration attempt.');
  if(current.integration.destination&&current.integration.worktree){
    if(result.data?.checks?.some(check=>check.status!=='completed'||!['success','neutral','skipped'].includes(check.conclusion)))
      throw Error('Wait for successful checks on the current pull request head.');
    const merge=result.data?.merge;
    if(merging){
      if(!merge||!(Date.parse(merge.at)>=Date.parse(gate?.at)))
        throw Error('Verify the approved pull request was merged after Gate 2.');

    }else if(merge)throw Error('Gate 2 must precede the merge.');
  }
  const qa=current.integration.qa;
  const pinned=qa?.prId??current.integration.receipt?.prId;
  if(pinned&&pinned!==result.receipt.prId)throw Error('The approved pull request identity changed.');
  if((current.integration.destination||current.job.correlation?.integration_work)&&(!qa?.evidence||qa.head!==result.receipt.headSha))
    throw Error('Wait for independent QA on the current pull request head.');
  const delivery=result.data?.delivery;
  if(delivery?.conflict||delivery?.drift||(!merging&&delivery?.merged))throw Error('PR conflict, target drift or already merged.');
  const required=p.content.settings?.requiredChecks??[];
  const ci=require('./integrations/delivery-proof.cjs').ci(result.data?.checks,required);
  if(ci==='failed'||(required.length&&ci!=='passed')||result.data?.checks?.length&&ci!=='passed')throw Error('Required CI is incomplete or failed.');
  if(qa?.assessment&&(qa.assessment.status!=='passed'||qa.assessment.scope?.head!==qa.head||
    qa.assessment.scope?.bundle!==qa.evidence?.bundleHash||qa.assessment.scope?.feature!==p.id||
    qa.assessment.scope?.project!==p.parent_project_id||qa.assessment.scope?.pr!==result.receipt.prId))throw Error('Independent QA assessment is incomplete.');
  return {attempt:current,delivery,prId:result.receipt.prId,ci};
}

async function verifyIntegrationQA(db,p,record,merging=false){
  const {attempt,prId}=await assertIntegrationHead(db,p,record.wp,record.head_sha,merging,record);
  const retained=attempt.integration.qa?.evidence;
  if(retained&&(record.bundle_hash!==retained.bundleHash||
    ['stage_one_report_id','blind_report_id','test_output_id'].some(key=>record.evidence?.[key]!==retained[key])))
    throw Error('Use the reports retained for the current QA cycle.');
  const cfg=require('./runtime.cjs').current();
  if(!cfg.runnerToken)throw Error('Runner QA evidence is unavailable.');
  const response=await fetch(cfg.runnerUrl+'/v1/integrations/evidence',{
    method:'POST',redirect:'error',signal:AbortSignal.timeout(30000),
    headers:{Authorization:'Bearer '+cfg.runnerToken,'Content-Type':'application/json'},
    body:JSON.stringify({projectId:attempt.job.work_package.project_id,workPackageId:record.wp,sha:record.head_sha,
      bundleHash:record.bundle_hash,evidence:record.evidence,criteria:attempt.job.work_package.acceptance_criteria})
  });
  const proof=response.ok?await response.json():null;
  if(proof?.verified!==true||proof.sha!==record.head_sha)
    throw Error('The independent Runner QA reports and passing tests must match the current integration head.');
  const latest=await assertIntegrationHead(db,p,record.wp,record.head_sha,merging,record);
  if(latest.prId!==prId||record.providerPR&&record.providerPR!==prId)throw Error('PR identity changed.');
  if(!merging){record.providerPR=prId;record.ci=latest.ci;record.integrationQA=proof;}
  return latest.delivery;
}

function recordGate2(p,body){
  assertDesignBaseline(p,String(body.work_package_id||''));
  const actor=clean(body.actor,'reviewer',80);
  const head=clean(body.head_sha,'merge head',64).toLowerCase();
  const pending=Object.values(p.content.jobs??{}).filter(job=>job.job?.work_package?.id===String(body.work_package_id)&&
   job.integration?.qa?.head===head&&job.integration.qa.evidence&&p.content.approvals?.[job.gate1]?.status==='approved');
  const retained=pending.length===1?pending[0].integration.qa.evidence:undefined;
  const bundle=clean(body.bundle_hash??retained?.bundleHash,'bundle hash',128);
  if(!/^[0-9a-f]{40}$/.test(head)&&!/^[0-9a-f]{64}$/.test(head))throw Error('Exact merge head required.');
  if(retained&&body.evidence&&Object.keys(body.evidence).some(key=>body.evidence[key]!==retained[key]))
    throw Error('Use only the evidence retained for the current QA cycle.');
  const evidence=retained||body.evidence||{};
  if(!evidence.stage_one_report_id||!evidence.blind_report_id||!evidence.test_output_id){
    throw Error('Gate 2 requires verified Stage 1, blind and test evidence.');
  }
  const wp=String(body.work_package_id||'');
  const cycle=pending[0]?.integration.qa.generation;
  const id='gate2:'+wp+':'+head+':'+bundle+(cycle>1?':'+cycle:'');
  p.content.approvals??={};
  const prior=Object.values(p.content.approvals).find(item=>item.gate==='gate2'&&item.wp===wp&&item.status==='approved');
  if(prior&&(prior.head_sha!==head||prior.bundle_hash!==bundle))prior.status='invalidated';
  const record={id,gate:'gate2',actor,rationale:clean(body.rationale||'Approved','rationale',2000),
    wp,head_sha:head,bundle_hash:bundle,evidence,status:'approved',at:new Date().toISOString()};
  p.content.approvals[id]=record;
  return record;
}

function recordMerge(p,body,provider){
  assertDesignBaseline(p,String(body.work_package_id||''));
  const sha=clean(body.merged_sha,'merged sha',64).toLowerCase();
  const wp=body.work_package_id!=null?String(body.work_package_id):'';
  const gate=Object.values(p.content.approvals||{}).find(item=>item.gate==='gate2'&&item.status==='approved'&&(!wp||item.wp===wp));
  if(!gate)throw Error('Gate 2 approval is required before recording a merge.');
  if(gate.providerPR&&!provider)throw Error('Provider confirmation required.');
  const verified=provider?require('./integrations/delivery-proof.cjs').confirm(gate,provider,sha,p.content.settings?.postMergeChecks):{};
  if(!provider&&gate.head_sha!==sha)throw Error('Merged SHA does not match the approved head.');
  const prior=p.content.merges?.[gate.wp];
  if(prior){
    if(prior.sha!==sha||prior.gate!==gate.id)throw Error('A different merge is already recorded.');
    return prior;
  }
  p.content.merge={...verified,sha,at:new Date().toISOString(),gate:gate.id,wp:gate.wp};
  p.content.merges??={};p.content.merges[gate.wp]=p.content.merge;
  return p.content.merge;
}

async function persist(db,p,actor,action,detail){
  await save(db,p,actor,action,detail);
}

async function bootstrapStory(db,p,wp){
 const binding=p.content.bootstrap?.workPackages?.[String(wp)];
 if(!binding||binding.isEpic)throw Error('Select a published, project-owned Bootstrap story');
 await require('./feature-tracker-scope.cjs').assertOwned(db,p.id,wp);
 const tracker=require('./planning-v2/publication.cjs').client({featureId:p.id}),story=await tracker('GET','/api/v3/work_packages/'+wp);
 const tasks=require('./grooming-tasks.cjs');
 if(tasks.questions(story.description?.raw||'').length)throw Error('Resolve the story questions before Gate 1');
 const snapshot=await tasks.snapshot({db,tracker,workPackageId:Number(wp),projectId:Number(openProjectId(p))});
 if(!snapshot.criteria.length)throw Error('Groom and review the story acceptance criteria before Gate 1');
 const blocked=await db.query(`SELECT 1 FROM pm_planning.blocker_story_state s WHERE s.project_id=$1 AND s.story_id=$2
 AND (s.failure IS NOT NULL OR jsonb_array_length(s.other_blocks)>0 OR EXISTS(SELECT 1 FROM pm_planning.blocker_story_links l WHERE l.project_id=s.project_id AND l.story_id=s.story_id AND l.state NOT IN ('satisfied','dismissed')))`,[p.id,wp]);
 if(blocked.rowCount)throw Error('The story still has unresolved execution blockers');
 return {id:Number(wp),title:story.subject,type:'User Story',revision:String(story.lockVersion),description:tasks.baseDescription(story.description?.raw||''),acceptance_criteria:snapshot.criteria};
}
function assertDesignBaseline(p,wp){
 require('./ux-delivery/readiness.cjs').assert(p,wp,'coding');
 const pin=p.content.uxDelivery?.stories?.[wp]?.designReference;
 if(!pin)return;
 const owned=ownedWorkPackage(p,wp),revision=String(owned?.revision||owned?.lockVersion||'');
 const approved=p.content.approvals?.['gate1:'+wp+':'+revision];
 if(!approved||approved.design_reference?.bundleHash!==pin.bundleHash)throw Error('The implemented design baseline changed; review a new story revision before merge approval.');
}
// Recheck after queueing and on every resumed launch. The Runner supplies
// identities from its immutable job snapshot, never a replacement destination.
async function currentAuthority(db,body){
 const {feature_id,project_id,work_package_id,repository_id,job_type,gate1,base_sha,base_branch}=body;
 if(!['develop','remediate','qa_stage_one','qa_stage_two'].includes(job_type)||!repository_id)return false;
 const owner=await require('./feature-tracker-scope.cjs').resolveOwner(db,project_id,work_package_id);
 if(!owner?.parent_project_id||owner.id!==feature_id)return false;
 if(body.binding_revision!=null&&String(body.binding_revision)!==owner.bindingRevision)return false;
 await require('./project-hierarchy.cjs').assertRunnerOwnership(db,feature_id,project_id,[repository_id]);
 const control=(await db.query('SELECT state FROM pm_workspace.execution_controls WHERE project=$1',[feature_id])).rows[0];
 if(['paused','aborted'].includes(control?.state))return false;
 const projected=owner.content.bootstrap?.approvedArtifacts?.['foundation-documentation']?.content?.pages?.['Foundation Impact'];
 if((projected||owner.content.approvals?.[gate1]?.projectFoundationProof)&&['develop','remediate'].includes(job_type)){
  await require('./bootstrap/readiness.cjs').admission(db,owner,work_package_id,{
   base:base_sha,repositoryId:repository_id,baseBranch:base_branch,gate1,requireExecutionApproval:true});
 }
 if(job_type==='develop'||gate1){
  const approval=owner.content.approvals?.[gate1];
  if(approval?.gate!=='gate1'||approval.status!=='approved'||approval.wp!==String(work_package_id)||
   approval.repository_id!==repository_id||approval.base_branch!==base_branch||approval.base_sha!==base_sha)return false;
 }
 return true;
}
module.exports={currentAuthority,registerExecutorBlocker,publishIntegration,recordGate1,developJob,submitDevelop,authorizeAndDispatch,integrationResult,verifyIntegrationQA,recordGate2,recordMerge,persist,openProjectId,bootstrapStory};
