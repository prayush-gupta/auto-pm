'use strict';
const {isDeepStrictEqual:equal}=require('node:util');
const policy=require('./executor-policy.cjs');
const local=require('./local-inference.cjs');
const runtime=require('../runtime.cjs');
const {hash}=require('../planning-modes.cjs');
const deny=()=>{throw Error('Independent authority unavailable');};
const qaRoles=['review','quality','functional','author','defect'];
const roles=[...qaRoles,'reconciliation','improvement','investigation','evidence','comparison'];

// Only the control plane can enroll immutable assignments. The transport accepts a lookup key.
function retained(db,manager,settings=runtime.current){
 async function executionSettings(featureId){
  const result=await manager.list({featureId},async action=>action==='read');
  const {rows:[row]}=await db.query('SELECT content FROM pm_workspace.features WHERE id=$1',[featureId]);
  return {...result,qaModel:row?.content.settings?.agentModels?.qa_stage_one};
 }
 // Called only by the trusted scheduler for canonical local QA requests.
 // Hosted runs and ad hoc investigation require separate control-plane enrollment.
 async function reserve(request){
  const {scope,key,executor,role,instruction}=request;
  if(!qaRoles.includes(role)||executor.provider!=='executor.opencode'||
     instruction!==require('./qa-assessment.cjs').instructions[role]||
     key!==require('node:crypto').createHash('sha256').update(JSON.stringify([scope,role,executor,instruction])).digest('hex'))deny();
  const {project,feature,execution}=scope;
  const cfg=await executionSettings(feature);
  if(cfg.scope.projectId!==project||!equal(executor,policy.resolve(cfg.execution,cfg.connections,undefined,cfg.qaModel)))deny();
  const {rows:[row]}=await db.query('SELECT content FROM pm_workspace.features WHERE id=$1 AND parent_project_id=$2',[feature,project]);
  const intent=row?.content.jobs?.[execution],job=intent?.job,qa=intent?.integration?.qa;
  const pin=local.binding(settings(),executor.model);
  const version=cfg.connections.find(c=>c.connectionId===executor.connectionId)?.check?.data?.version;
  if(!qa?.evidence||!pin.weights||!pin.revision||!['1.19.6','2.1.3'].includes(version)||
     !equal(scope,{project,feature,execution,pr:qa.prId,head:qa.head,bundle:qa.evidence.bundleHash,generation:qa.generation}))deny();
  const revision={pr:qa.prId,generation:qa.generation,bundle:qa.evidence.bundleHash,head:qa.head,
   base:job.repository.base_sha,gate:intent.gate1,job:hash(job)};
  const assignment={request,repository:job.repository.repository_id,seconds:require('../timeout-policy.cjs').seconds('opencode.review'),version,pin,revision};
  await db.query(`INSERT INTO iam.independent_grants(session_key,project,feature,execution,assignment,expires_at)
    VALUES ($1,$2,$3,$4,$5,now()+interval '30 minutes') ON CONFLICT DO NOTHING`,
    [key,project,feature,execution,assignment]);
 }
 async function revoke({projectId,featureId},key){
  const result=await db.query(`UPDATE iam.independent_grants SET revoked_at=now()
    WHERE project=$1 AND feature=$2 AND session_key=$3 AND revoked_at IS NULL`,[projectId,featureId,key]);
  return result.rowCount===1;
 }
 async function resolve(key){
  if(!/^[a-f0-9]{64}$/.test(key))deny();
  const {rows:[row]}=await db.query(`SELECT g.*,f.content FROM iam.independent_grants g
    JOIN pm_workspace.features f ON f.id=g.feature AND f.parent_project_id=g.project
    JOIN pm_workspace.project_repositories r ON r.project=g.project AND r.repository_id=g.assignment->>'repository'
    LEFT JOIN pm_workspace.execution_controls c ON c.project=f.id
    WHERE session_key=$1 AND revoked_at IS NULL AND expires_at>now()
    AND coalesce(c.state,'') NOT IN ('paused','aborted')`,[key]);
  if(!row)deny();
  const {project,feature,execution,assignment:a,content}=row;
  const {request,repository,seconds,version,pin}=a;
  const {role,scope}=request;
  const intent=content.jobs?.[execution],job=intent?.job,qa=intent?.integration?.qa;
  const gate=content.approvals?.[intent?.gate1];
  if(!qa?.blind?.request||!qa.evidence?.bundleHash||!qa.generation||qa.conflict||intent.integration.successor||
     content.liveExecutionAuto?.enabled!==true||intent.idempotency_key!==execution||
     !roles.includes(role)||request.key!==key||scope.project!==project||scope.feature!==feature||
     scope.head!==qa.head||!qa.prId||!equal(a.revision,{pr:qa.prId,generation:qa.generation,bundle:qa.evidence.bundleHash,
       head:qa.head,base:job.repository.base_sha,gate:intent.gate1,job:hash(job)})||
     gate?.gate!=='gate1'||gate.id!==intent.gate1||job.job_type!=='develop'||job.correlation?.gate1!==gate.id||
     qa.blind.request.correlation?.integration_execution_key!==execution||qa.blind.request.work_package?.project_id!==feature||
     gate.status!=='approved'||gate.repository_id!==repository||job.repository.repository_id!==repository||
     gate.base_sha!==job.repository.base_sha||gate.base_branch!==job.repository.base_branch||
     gate.branch!==job.inputs.job_branch||gate.wp!==job.work_package.id||job.work_package.project_id!==feature||
     !equal(gate.criteria,job.work_package.acceptance_criteria)||!Number.isInteger(seconds)||seconds<1||seconds>(request.executor?.provider==='executor.opencode'?1800:120)||
     !['1.19.6','2.1.3','0.175.0','0.176.0'].includes(version))deny();
  const cfg=await executionSettings(feature);
  const executor=policy.resolve(cfg.execution,cfg.connections,{connectionId:request.executor.connectionId},
    qaRoles.includes(role)?cfg.qaModel:pin?.model);
  const connection=cfg.connections.find(c=>c.connectionId===executor.connectionId);
  const model=executor.model;
  if(qaRoles.includes(role)){
   const canonicalScope={project,feature,execution,pr:qa.prId,head:qa.head,bundle:qa.evidence.bundleHash,generation:qa.generation};
   if(request.instruction!==require('./qa-assessment.cjs').instructions[role]||
      key!==require('node:crypto').createHash('sha256').update(JSON.stringify([canonicalScope,role,executor,request.instruction])).digest('hex'))deny();
  }
  const hosted=executor.provider==='executor.codex';
  if(hosted&&seconds>120)deny();
  if(hosted){
   // Only an explicitly enrolled project subscription may transmit source.
   if(!equal(a.hosted,{project,feature,key,head:qa.head,connectionId:executor.connectionId,model,
      subscription:true,sourceApproved:true})||pin||role==='comparison'||role==='author'||
      !['0.175.0','0.176.0'].includes(version))deny();
  }else if(!['1.19.6','2.1.3'].includes(version)||executor.provider!=='executor.opencode'||
     !pin?.weights||!pin.revision||!equal(pin,local.binding(settings(),model))||/[:-]cloud$/i.test(model))deny();
  if(cfg.scope.projectId!==project||cfg.scope.featureId!==feature||!equal(executor,request.executor)||
     connection?.check?.data?.version!==version||!model)deny();
  if(role!=='comparison'){
   if(!equal(scope,{project,feature,execution,pr:qa.prId,head:qa.head,bundle:qa.evidence.bundleHash,generation:qa.generation})||
      !equal(request.permissions,{freshSession:true,disposable:true,readOnlyRepository:true,testOverlay:role==='author',
       publish:false,approve:false,merge:false})||!request.instruction)deny();
  }else if(!a.plan||a.plan.projectId!==project||a.plan.featureId!==feature||a.plan.mode!=='disposable'||
     a.plan.publication!==false||a.plan.businessAssignment!==false||!a.plan.approval||a.plan.base!==qa.head||
     !equal(request.assignment.limits,a.plan.limits)||request.assignment.contextHash!==a.plan.contextHash||request.reservation!==a.plan.id||request.assignment?.task!==a.plan.task||
     request.assignment.base!==qa.head||request.assignment.limits.seconds!==seconds||
     !a.plan.candidates.some(c=>c.id===request.candidate&&c.configuration.model===model&&c.paid===false))deny();
  const format=' Return only JSON {status,references,criteria,findings}. Cite real source lines as path:line in references. '+
   'criteria is the complete list of checked criterion IDs. findings is an array of objects with requirement (ID), '+
   'kind (defect, uncertain or suggestion), severity (critical, high, medium or low), file, line (integer), evidence '+
   '(one cited path:line), explanation, correction, reproduce, confidence (high, medium or low), verification '+
   '(confirmed or unconfirmed). Only confirmed behavior violations are defects. Use status passed, failed, not verifiable or human review required.';
  const supplement=role==='author'?
   ' Include additions in that JSON object. additions.files maps new tests/qa/test_*.py paths to complete module text. '+
   'additions.coverage maps approved criterion IDs to arrays of new module.Class.test_method names. '+
   'Do not edit existing files. Retained gaps: '+JSON.stringify({quality:qa.quality,gaps:qa.gaps,
    findings:qa.assessment?.remediation?.findings}).slice(0,2500):'';
  const context=['quality','author','functional'].includes(role)?
   ' Inspect the immutable suite under .autopm-suite/tests/qa. A functional assignment also gets a separate Runner replay.':'';
  const brief=role==='comparison'?request.assignment.task:request.instruction+'\nApproved criteria\n'+JSON.stringify(gate.criteria)+(qaRoles.includes(role)?format+context+supplement:'');
  if(brief.length>12000||!await require('./qualified-schedule.cjs').qaAuthority(db,manager,qa.blind.request))deny();
  return {request,key,project,feature,repository,head:qa.head,role,provider:executor.provider,model,
   ...(qaRoles.includes(role)?{proof:{projectId:feature,workPackageId:job.work_package.id,sha:qa.head,
    bundleHash:qa.evidence.bundleHash,evidence:qa.evidence,criteria:gate.criteria}}:{}),
   version,seconds,brief,publication:false,revision:a.revision,correlation:hosted?{subscription:a.hosted}:{local_runtime:pin},
   ...(role==='comparison'?{contextHash:request.assignment.contextHash}:{}),
   policy:{allowed_providers:hosted?['codex']:['ollama'],cloud_authorized:hosted,max_attempts:1,max_duration_seconds:seconds,max_cost_usd:0}};
 }
 async function reservation({projectId,featureId},id){
  const {rows}=await db.query(`SELECT assignment->'plan' AS plan FROM iam.independent_grants
    WHERE project=$1 AND feature=$2 AND assignment->'plan'->>'id'=$3 AND revoked_at IS NULL AND expires_at>now()`,
    [projectId,featureId,id]);
  if(!rows.length||rows.some(r=>!equal(r.plan,rows[0].plan)))deny();
  return rows[0].plan;
 }
 async function authorize(request){
  const grant=await resolve(request.key);
  if(!equal(grant.request,request))deny();
  return grant;
 }
 async function launch(grant,mode='launch'){
  const cfg=settings();
  if(!cfg.runnerToken)deny();
  const response=await fetch(cfg.runnerUrl+'/v1/integrations/independent',{method:'POST',redirect:'error',
   headers:{Authorization:'Bearer '+cfg.runnerToken,'Content-Type':'application/json'},
   body:JSON.stringify({key:grant.key,mode}),signal:AbortSignal.timeout(15000)});
  if(!response.ok)deny();
  const receipt=await response.json();
  if(receipt.state==='completed'&&(!/^[a-f0-9]{64}$/.test(receipt.evidence)||
     !/^autopm-independent-[a-f0-9]{32}$/.test(receipt.environment)))deny();
  return receipt;
 }
 // A session is not an assessment. Do not elevate model assertions into delivery proof.
 async function review(request,receipt){
  const grant=await authorize(request);
  if(!qaRoles.includes(request.role))return {status:'human review required',findings:[]};
  const {rows:[row]}=await db.query('SELECT content FROM pm_workspace.features WHERE id=$1 AND parent_project_id=$2',
    [grant.feature,grant.project]);
  const intent=row?.content.jobs?.[request.scope.execution];
  if(!intent||hash(intent.job)!==grant.revision.job)deny();
  return require('./qa-assessment.cjs').reviewReceipt(grant,receipt,intent);
 }
 async function recover(request,mode='observe'){
  if(!['observe','reconcile'].includes(mode))deny();
  const grant=await authorize(request);
  const result=await launch(grant,mode);
  if(!equal(grant,await authorize(request))||result.key!==request.key)deny();
  return result;
 }
 // Re-read the authenticated Runner receipt without accepting a client-supplied grant
 // or returning transport events, prompts, test source, credentials or raw logs.
 async function evidence(feature,key,canRead){
  if(!/^[a-f0-9]{64}$/.test(key)||typeof canRead!=='function')deny();
  const {scope}=await manager.list({featureId:feature.id},canRead);
  if(scope.featureId!==feature.id||scope.projectId!==feature.parent_project_id)deny();
  const intent=Object.values(feature.content.jobs??{}).find(i=>{
   const qa=i.integration?.qa;
   return qa&&!i.integration.successor&&[...qa.assessment?.results??[],...qa.supplemental?.results??[]]
    .some(r=>r.key===key&&r.session);
  });
  if(!intent)deny();
  const grant=await resolve(key);
  if(grant.project!==scope.projectId||grant.feature!==scope.featureId||
     grant.request.scope.execution!==intent.idempotency_key||!qaRoles.includes(grant.role))deny();
  const receipt=await recover(grant.request,'observe');
  const retained=[...intent.integration.qa.assessment?.results??[],...intent.integration.qa.supplemental?.results??[]]
   .find(r=>r.key===key);
  if(receipt.state!=='completed'||receipt.session!==retained.session||receipt.evidence!==retained.evidence||
     receipt.role!==retained.role||receipt.head!==intent.integration.qa.head||!receipt.report)deny();
  const assessment=await review(grant.request,receipt);
  if(!assessment.references?.length||!await canRead('read',scope))deny();
  return {head:receipt.head,role:receipt.role,evidence:receipt.evidence,session:receipt.session,
   model:receipt.requestedModel,...assessment};
 }
 return {executionSettings,evidence,recover,reserve,revoke,resolve,authorize,reservation,launch,review};
}
module.exports={retained};
