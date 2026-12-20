'use strict';
const {isDeepStrictEqual:equal}=require('node:util');
const {createHash}=require('node:crypto');
const hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');

// Installation-owned callbacks. Read grants from retained authority on each use.
// A transport receipt alone cannot certify findings or a successful test run.
function independent({executionSettings,authorize,reservation,launch,review}){
 const plans=new Map();
 async function run(request,expectedRepository){
  const grant=structuredClone(await authorize(request));
  const {role,key,scope,executor}=request;
  const hosted=executor.provider==='executor.codex';
  const subscription=grant?.correlation?.subscription;
  const permitted=hosted?
   ['hosted','hybrid'].includes(executor.strategy)&&grant?.policy?.cloud_authorized===true&&
    equal(grant.policy.allowed_providers,['codex'])&&grant.policy.max_cost_usd===0&&
    equal(subscription,{key,project:scope.project,feature:scope.feature,head:scope.head,model:executor.model,
     connectionId:executor.connectionId,subscription:true,sourceApproved:true})&&!['author','comparison'].includes(role):
   executor.provider==='executor.opencode'&&['local','hybrid'].includes(executor.strategy)&&
    grant?.policy?.cloud_authorized===false&&equal(grant.policy.allowed_providers,['ollama']);
  if(!permitted||!grant||expectedRepository&&grant.repository!==expectedRepository||!equal(grant.request,request)||grant.publication!==false||grant.key!==key||
     grant.head!==scope.head||grant.project!==scope.project||grant.feature!==scope.feature||
     grant.role!==role||!grant.repository||!grant.brief||!executor.model||
     grant.provider!==executor.provider||grant.model!==executor.model)
   throw Error('Independent assignment unavailable');
  if(role==='comparison'&&(grant.brief!==request.assignment.task||
      grant.seconds!==request.assignment.limits.seconds||grant.contextHash!==request.assignment.contextHash))
   throw Error('Comparison assignment changed');
  const runtime=hosted?'codex':require('./local-inference.cjs').provider(grant);
  if(executor.runtime&&executor.runtime!==(grant.correlation?.local_runtime?.runtime??'ollama'))
   throw Error('Independent runtime changed');
  const receipt=await launch(structuredClone(grant));
  if(!equal(grant,await authorize(request))||receipt?.key!==key||receipt.head!==scope.head||
     receipt.role!==role||receipt.runtime!==runtime||receipt.requestedModel!==grant.model)throw Error('Independent session binding changed');
  if(receipt.state==='pending')return {key,state:'pending'};
  if(receipt.state!=='completed'||!receipt.session||!receipt.evidence||!receipt.environment)
   throw Error('Independent session requires reconciliation');
  return receipt;
 }
 async function runQA(request){
  if(!['review','quality','author','functional','defect'].includes(request.role))throw Error('Unknown QA role');
  const receipt=await run(request);
  if(receipt.state==='pending')return receipt;
  const assessment=await review(request,receipt);
  return {key:request.key,state:'succeeded',session:receipt.session,model:receipt.requestedModel,
   evidence:receipt.evidence,...(assessment.replay?{replay:assessment.replay}:{}),status:assessment.status,references:assessment.references,findings:assessment.findings};
 }
 async function inspectComparison(scope,id){
  const plan=structuredClone(await reservation(scope,id));
  if(!plan||plan.id!==id||plan.projectId!==scope.projectId||plan.featureId!==scope.featureId||
     !plan.approval||plan.mode!=='disposable'||plan.publication!==false||plan.businessAssignment!==false||
     !plan.limits||!plan.task||!plan.contextHash||!plan.criteria?.length||!/^[a-f0-9]{40}$/.test(plan.base)||
     !Array.isArray(plan.candidates)||plan.candidates.length<2||
     new Set(plan.candidates.map(c=>c.id)).size!==plan.candidates.length||
     plan.candidates.some(c=>!c.id||c.paid!==false||c.provider!=='executor.opencode'||!c.configuration?.model))
   throw Error('Comparison unavailable');
  const key=hash([scope.projectId,scope.featureId,id]);
  if(plans.has(key)&&!equal(plan,plans.get(key)))throw Error('Reservation changed');
  plans.set(key,structuredClone(plan));
  return plan;
 }
 async function runComparison(scope,id){
  const plan=await inspectComparison(scope,id);
  const {approval,task,criteria,limits,base,contextHash,projectId,featureId}=plan;
  const common={approval,task,criteria,limits,base,contextHash,projectId,featureId};
  const rows=[];
  let repository;
  for(const candidate of plan.candidates){
   await inspectComparison(scope,id);
   const request={scope:{project:projectId,feature:featureId,head:base},role:'comparison',
    key:hash([plan,candidate.id]),reservation:id,candidate:candidate.id,assignment:common,
    executor:{...candidate.configuration,provider:candidate.provider}};
   const authorized=await authorize(request);
   repository??=authorized.repository;
   if(repository!==authorized.repository)throw Error('Comparison repository changed');
   const receipt=await run(request,repository);
   if(receipt.state==='pending')return {state:'pending'};
   const evaluation=await review(request,receipt);
   rows.push({...common,reservation:id,candidate:candidate.id,configuration:candidate.configuration,
    provider:candidate.provider,model:receipt.requestedModel,paid:false,publication:false,businessAssignment:false,
    isolated:true,environment:receipt.environment,durationMs:receipt.durationMs,usage:receipt.usage,
    costUSD:receipt.costUSD,head:evaluation.head,qa:evaluation.qa});
  }
  await inspectComparison(scope,id);
  return rows;
 }
 async function investigate(request){
  if(!['reconciliation','improvement','investigation','evidence'].includes(request.role))throw Error('Unknown investigation');
  return run(request);
 }
 return {executionSettings,runQA,inspectComparison,runComparison,investigate};
}
module.exports={independent};
