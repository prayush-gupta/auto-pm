'use strict';
const {createHash}=require('node:crypto');
const {ci}=require('./delivery-proof.cjs');
const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const instructions={
 review:'Review the exact base-to-head diff and relevant source against approved requirements, ADRs, standards, conventions and designs. Check failure paths, performance, maintainability, dependencies and defensive security. Separate verified defects, suggestions and uncertainty.',
 author:'Add independent executable tests for uncovered criteria and scenarios in new tests/qa files. Preserve all existing tests. Return a supplemental bundle for Runner replay.',
 quality:'Inspect immutable tests against each requirement. Find missing normal, boundary, negative, recovery and isolation scenarios, invalid assumptions, ineffective assertions and tests that never exercise behavior. Request supplemental tests for gaps.',
 functional:'Investigate the real user journey in a disposable environment. Use authorized test identities only. Check navigation, forms, responsive layouts and design evidence, API rules and authorization, isolated migrations, consistency and rollback as applicable.',
 defect:'Reproduce the reported failure independently. Return steps, expected and observed behavior and evidence.'
};
const text=s=>typeof s==='string'&&s.length<=2000&&s.trim()&&!/(?:bearer\s|password\s*=|api[_-]?key\s*=|sk-[\w-]{12})/i.test(s);
const states=['passed','failed','not verifiable','not applicable','not executed','infrastructure failure','human review required'];
function finding(f,ids){
 if(!ids.includes(f?.requirement)||!['critical','high','medium','low'].includes(f.severity)||
    !['defect','suggestion','uncertain'].includes(f.kind)||
    ![f.evidence,f.explanation,f.correction,f.reproduce].every(text)||
    f.file!=null&&!text(f.file)||f.line!=null&&(!Number.isSafeInteger(f.line)||f.line<1))
  throw Error('Incomplete finding');
 const {kind,severity,requirement,file,line,evidence,explanation,correction,reproduce}=f;
 return {kind,severity,requirement,file,line,evidence,explanation,correction,reproduce,status:'open',
  ...(f.confidence?{confidence:f.confidence,verification:f.verification}:{})};
}
// Manager must derive scope and authorized context from the retained development
// grant, and enforce the permissions before allocating a session.
async function assess(manager,intent,featureId,roles=['review','quality','functional'],policy,parentProject){
 const qa=intent.integration.qa;
 const settings=await manager.executionSettings(featureId);
 const resolver=policy??require('./executor-policy.cjs');
 const scope={project:settings.scope.projectId,feature:featureId,execution:intent.idempotency_key,pr:qa.prId,
  head:qa.head,bundle:qa.evidence?.bundleHash,generation:qa.generation};
 if(parentProject!==scope.project||intent.job.work_package.project_id!==featureId||!scope.project||settings.scope.featureId!==featureId||!scope.execution||!scope.bundle||!scope.head||!scope.pr||
    !roles.length||new Set(roles).size!==roles.length)throw Error('Missing QA authority');
 const ids=intent.job.work_package.acceptance_criteria.map(c=>c.id);
 const requests=roles.map(role=>{
  if(!Object.hasOwn(instructions,role))throw Error('Unknown QA role');
  const executor=resolver.resolve(settings.execution,settings.connections,settings.qaRoles?.[role],settings.qaModel);
  const key=hash([scope,role,executor,instructions[role]]);
  return {scope,key,role,executor,instruction:instructions[role],permissions:{freshSession:true,
   disposable:true,readOnlyRepository:true,testOverlay:role==='author',publish:false,approve:false,merge:false}};
 });
 const results=await Promise.all(requests.map(async request=>{
  const {role,executor,key}=request;
  if(executor.provider==='executor.opencode'&&manager.reserveIndependent)await manager.reserveIndependent(request);
  const result=await manager.runQA(request);
  if(result?.state==='pending'&&result.key===key)return {role,executor,key,status:'not executed'};
  if(result?.key!==key||result.state!=='succeeded'||!text(result.session)||!text(result.evidence)||
     !states.includes(result.status)||!Array.isArray(result.findings)||!text(result.model)||
     (executor.model&&result.model!==executor.model)||result.session===intent.integration.receipt?.externalId)throw Error('Unverified QA response');
  const findings=result.findings.map(f=>finding(f,ids));
  const status=findings.some(f=>f.kind==='defect')?'failed':findings.some(f=>f.kind==='uncertain')?'human review required':result.status;
  return {key,role,executor,status,prompt:hash(request.instruction),session:result.session,model:result.model,evidence:result.evidence,references:result.references,...(result.replay?{replay:result.replay}:{}),findings};
 }));
 const sessions=results.map(x=>x.session).filter(Boolean);
 if(new Set(sessions).size!==sessions.length)throw Error('QA session reused');
 const findings=results.flatMap(x=>x.findings??[]);
 const status=results.some(x=>!x.session)?'pending':results.some(x=>x.status==='failed')?'failed':results.every(x=>x.status==='passed'||
  x.role==='functional'&&x.status==='not applicable')?'passed':'human review required';
 return {scope,status,results,findings,remediation:{scope,findings:findings.filter(f=>f.kind==='defect')}};
}
function summary(intent,merge,approved){
 const {qa,qaHistory=[]}=intent.integration;
 if(!qa)return null;
 const a=qa.assessment;
 const evidence=qa.evidence;
 const coverage=qa.criteria??[];
 const ids=intent.job.work_package.acceptance_criteria?.map(x=>x.id)??[];
 const covered=ids.length&&ids.every(id=>coverage.some(c=>c.id===id&&c.verdict==='pass'&&c.test_ids?.length));
 const checks={stageOne:qa.failedPhase==='stageOne'?qa.failure??'not verifiable':evidence?.stage_one_report_id||qa.blind?'passed':'not executed',
  blind:qa.failedPhase==='blind'?qa.failure??'not verifiable':evidence?.blind_report_id?'passed':'not executed',
  coverage:covered?'passed':'not verifiable',regression:qa.regression?.status??'not executed',
  visual:qa.visual?.status??(intent.job.design_reference?'not executed':'not applicable'),ci:qa.ci??'not verifiable',
  review:'not executed',quality:'not executed',functional:'not executed'};
 for(const result of a?.results??[])checks[result.role]=result.status;
 const failed=coverage.some(c=>c.verdict==='fail')||qa.conflict||a?.status==='failed'||Object.values(checks).includes('failed');
 const complete=!qa.failedPhase&&!qa.conflict&&evidence?.stage_one_report_id&&evidence?.blind_report_id&&evidence?.test_output_id&&
  a?.scope?.head===qa.head&&a?.scope?.bundle===evidence.bundleHash&&a?.scope?.pr===qa.prId&&covered&&a?.status==='passed'&&['review','quality','functional'].every(role=>
  checks[role]==='passed'||role==='functional'&&checks[role]==='not applicable')&&
  ['regression','visual','ci'].every(k=>['passed','not applicable'].includes(checks[k]));
 const runnerFindings=coverage.filter(c=>c.verdict==='fail').map(c=>({
  kind:'defect',severity:'high',status:'open',requirement:c.id,evidence:c.evidence_id,
  explanation:'Mapped acceptance test failed',reproduce:'Replay '+(c.test_ids??[]).join(', ')+' on '+qa.head,
  correction:'Investigate the failed behavior against the approved criterion and retain the failing test.'
 }));
 const remediation={scope:{execution:intent.idempotency_key,head:qa.head,pr:qa.prId,bundle:qa.bundle,...a?.scope},
  findings:[...a?.remediation?.findings??[],...runnerFindings],regressionLog:qa.regression?.log_hash};
 const recommendation=failed?'Remediation required':qa.failedPhase?'Verification incomplete':complete?'QA passed':'Human review required';
 return {recommendation,checks,coverage,evidence,bundle:evidence?.bundleHash??qa.bundle,head:qa.head,
  findings:[...a?.findings??[],...runnerFindings],agents:[...a?.results??[],...qa.supplemental?.results??[]],quality:qa.quality,gaps:qa.gaps,regression:qa.regression,
  visual:qa.visual,model:qa.stageOne?.request?.model,remediation,
  history:qaHistory.map(row=>({head:row.head,failedPhase:row.failedPhase,remediation:row.assessment?.remediation,supplemental:row.supplemental})),
  delivery:merge?.proof?.verified?'Merge confirmed':approved?'Delivery approved':'Awaiting approval',
  postMerge:merge?.postMerge??'not executed',action:merge?.action,mergedSha:merge?.proof?.sha,
  postHistory:merge?.history?.map(row=>({at:row.at,status:row.status})),checksAtMerge:merge?.proof?.checks,
  completed:Boolean(complete&&approved&&merge?.proof?.verified&&merge.postMerge==='passed')};
}
function collect(qa,result){
 if(result?.commit_sha!==qa.head)return;
 qa.bundle=result.test_bundle_hash;
 qa.criteria=result.criteria;
 qa.quality=result.quality;
 qa.gaps=result.scenario_gaps;
 qa.regression=result.regression;
 const visual=result.visual_evidence;
 if(visual)qa.visual={status:visual.status,screenshots:visual.screenshots?.map(s=>s.artifactHash)};
}
function reviewReceipt(grant,receipt,intent){
 const {role,revision}=grant,qa=intent.integration.qa;
 const pending={status:'human review required',findings:[]};
 const r=receipt.report;
 if(!r)return pending;
 if(!['key','project','feature','repository','head','role','provider'].every(k=>receipt[k]===grant[k])||
    receipt.requestedModel!==grant.model||receipt.state!=='completed'||!text(receipt.session)||
    !/^[a-f0-9]{64}$/.test(receipt.evidence)||!require('node:util').isDeepStrictEqual(receipt.revision,revision)||
    qa.head!==revision.head||qa.generation!==revision.generation||qa.prId!==revision.pr||
    qa.evidence?.bundleHash!==revision.bundle||qa.conflict||intent.integration.successor)
  throw Error('Stale independent evidence');
 const ids=intent.job.work_package.acceptance_criteria.map(c=>c.id);
 if(!ids.length||!Array.isArray(r.criteria)||r.criteria.length!==ids.length||!ids.every(id=>r.criteria.includes(id))||
    !Array.isArray(r.references)||!r.references.length||!r.references.every(x=>text(x)&&/^[\w./-]+:[1-9]\d*$/.test(x)&&!x.includes('..'))||
    !Array.isArray(r.findings)||!['passed','failed','human review required','not verifiable'].includes(r.status))return pending;
 let findings;
 try{
  findings=r.findings.map(f=>{
   if(!['low','medium','high'].includes(f.confidence)||!['confirmed','unconfirmed'].includes(f.verification)||
      !r.references.includes(f.evidence)||f.evidence!==f.file+':'+f.line)throw Error('Invalid evidence');
   return finding(f.kind==='defect'&&f.verification!=='confirmed'?{...f,kind:'uncertain'}:f,ids);
  });
 }catch{return pending;}
 const proof=receipt.verified;
 const replay=proof?.verified===true&&proof.sha===qa.head&&proof.testOutputId===qa.evidence.test_output_id&&
  proof.reports?.length===2&&proof.reports[0]===qa.evidence.stage_one_report_id&&proof.reports[1]===qa.evidence.blind_report_id&&
  ['stage_one_report_id','blind_report_id','test_output_id'].every(k=>text(qa.evidence[k]))&&
  qa.evidence.stage_one_report_id!==qa.evidence.blind_report_id&&qa.bundle===revision.bundle&&
  ids.every(id=>qa.criteria?.some(c=>c.id===id&&c.verdict==='pass'&&c.test_ids?.length));
 let status=r.status;
 if(findings.some(f=>f.kind==='defect'))status='failed';
 else if(findings.some(f=>f.kind==='uncertain')||status==='failed'||status==='passed'&&
   (!replay||!['review','quality','functional'].includes(role)||
    role==='quality'&&(qa.quality?.length||qa.gaps?.length)||
    role==='functional'&&(intent.job.design_reference&&qa.visual?.status!=='passed'||
     receipt.functional?.outcome!=='success'||!text(receipt.functional.evidence)||
     receipt.functional.evidence===qa.evidence.test_output_id||
     !ids.every(id=>receipt.functional.criteria?.some(c=>c.id===id&&c.verdict==='pass'&&
      c.evidence_id===receipt.functional.evidence&&c.test_ids?.length)))))status=pending.status;
 if(role==='author'&&replay&&receipt.replay){
  const proof=receipt.replay;
  if(proof.head!==qa.head||proof.original!==revision.bundle||proof.bundle===revision.bundle||
     !/^[a-f0-9]{64}$/.test(proof.bundle)||!/^test_[a-f0-9]{32}$/.test(proof.evidence)||
     !['tests_failed','success','timeout'].includes(proof.outcome))throw Error('Invalid supplemental replay');
  return {status:proof.outcome==='tests_failed'?'failed':pending.status,findings,
   replay:{head:proof.head,bundle:proof.bundle,evidence:proof.evidence,outcome:proof.outcome},
   references:[...r.references,proof.evidence]};
 }
 return {status,findings,references:[...r.references,...(role==='functional'&&text(receipt.functional?.evidence)?[receipt.functional.evidence]:[])]};
}
// Only the approved worktree flow may offer a new Gate 1 for an independent defect.
function repairable(intent){
 const qa=intent.integration?.qa;
 if(!qa||qa.providerMerged||qa.conflict||intent.integration.successor)return false;
 if(qa.failedPhase)return !qa.evidence;
 const a=qa.assessment,scope=a?.scope;
 return Boolean(intent.integration.worktree&&a?.status==='failed'&&qa.supplemental?.status!=='pending'&&
  scope?.execution===intent.idempotency_key&&scope?.head===qa.head&&scope?.pr===qa.prId&&
  scope?.feature===intent.job.work_package.project_id&&scope?.bundle===qa.evidence?.bundleHash&&
  scope?.generation===qa.generation&&a.remediation?.findings?.some(f=>f.kind==='defect'&&f.verification==='confirmed'));
}
function regression(intent){
 const qa=intent.integration.qa;
 const author=[...(intent.integration.qaHistory??[]),qa].findLast(row=>row?.supplemental?.results?.some(
  r=>r.role==='author'&&['success','tests_failed'].includes(r.replay?.outcome)))?.supplemental.results.find(r=>r.role==='author');
 return author?{author:author.key,bundle:author.replay.bundle,execution:intent.idempotency_key}:intent.integration.regressionSuite;
}
module.exports={repairable,regression,reviewReceipt,instructions:Object.freeze(instructions),assess,summary,collect,ci};
