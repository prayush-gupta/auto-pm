'use strict';
const {isDeepStrictEqual:equal}=require('node:util');
const number=x=>Number.isFinite(x)&&x>=0?x:null;
const mean=xs=>xs.length&&xs.every(x=>x!=null)?xs.reduce((a,b)=>a+b,0)/xs.length:null;

// Input is a feature-scoped Manager history read, never an HTTP request body.
// Comparisons below accept only Manager-issued records.
function select(records,scope,filters={}){
 if(!scope.projectId||!scope.featureId)throw Error('Authorized Feature scope required');
 return records.filter(r=>r.projectId===scope.projectId&&r.featureId===scope.featureId&&
  ['agent','provider','model','strategy','prompt'].every(k=>!filters[k]||filters[k]===r[k])&&
  (!filters.from||Date.parse(r.at)>=Date.parse(filters.from))&&(!filters.to||Date.parse(r.at)<=Date.parse(filters.to)));
}
function measure(r){
 const verified=q=>Boolean(q?.independent&&q.status==='passed'&&q.head&&q.bundle&&q.evidence&&!q.findings.some(f=>f.kind!=='suggestion')&&
  r.criteria.length&&r.criteria.every(c=>q.passed?.includes(c)));
 const last=r.qa.at(-1);
 return {provider:r.provider,model:r.model,strategy:r.strategy,agent:r.agent,prompt:r.prompt,
  firstPass:verified(r.qa[0]),success:verified(last)&&last.head===r.head,
  criteria:r.criteria.length,satisfied:r.criteria.filter(c=>last?.passed?.includes(c)).length,
  defects:r.qa.reduce((n,q)=>n+q.findings.filter(f=>f.kind==='defect').length,0),
  cycles:number(r.remediations),interventions:number(r.interventions),durationMs:number(r.durationMs),
  usage:r.usage??null,costUSD:number(r.costUSD),costSource:r.costSource??null,
  configuration:r.configuration,limits:r.limits};
}
// Feature 10 owns the reservation, explicit billing consent and workspaces.
// Never fall back to a production startRun call if this capability is absent.
async function comparison(manager,scope,reservation){
 if(!scope.projectId||!scope.featureId||!reservation)throw Error('Missing comparison scope');
 const plan=await manager.inspectComparison(scope,reservation);
 if(plan?.id!==reservation||plan.projectId!==scope.projectId||plan.featureId!==scope.featureId||
    !plan.approval||!plan.contextHash||!plan.task||!plan.criteria?.length||!plan.limits||
    !/^[0-9a-f]{40}$/.test(plan.base)||plan.mode!=='disposable'||plan.publication!==false||
    plan.businessAssignment!==false||!Array.isArray(plan.candidates)||plan.candidates.length<2||
    plan.candidates.some(c=>!c.id||!c.configuration||c.paid!==false&&
     !(c.billingConsent?.explicit===true&&c.billingConsent.reservation===reservation&&c.billingConsent.candidate===c.id))||
    new Set(plan.candidates.map(c=>c.id)).size!==plan.candidates.length)
  throw Error('Unapproved comparison or billing consent');
 const rows=await manager.runComparison(scope,reservation);
 if(rows?.state==='pending')return {state:'pending',reservation};
 if(!Array.isArray(rows)||rows.length!==plan.candidates.length||
   plan.candidates.some(c=>!rows.some(r=>r.candidate===c.id&&equal(c.configuration,r.configuration)&&
    r.provider===c.provider&&r.reservation===reservation&&r.paid===c.paid&&
    ['approval','contextHash','task','criteria','limits','base'].every(k=>equal(plan[k],r[k])))))
  throw Error('Comparison evidence differs from reservation');
 return {state:'complete',reservation,metrics:compare(rows,scope)};
}
function compare(records,scope){
 const rows=select(records,scope);
 if(rows.length<2||rows.length!==records.length)throw Error('Two scoped runs required');
 const fields=['approval','task','base','contextHash','criteria','limits'];
 const ids=new Set();
 return rows.map(r=>{
  if(fields.some(k=>!r[k]||!equal(r[k],rows[0][k]))||!r.criteria.length||!r.configuration||
    !r.environment||ids.has(r.environment)||!r.isolated||r.publication!==false||r.businessAssignment!==false||
    !r.qa.length||r.qa.some(q=>!q.independent)||r.paid!==false&&!r.paidAuthorization)
   throw Error('Unqualified comparison');
  ids.add(r.environment);
  return measure(r);
 });
}
function trends(records,scope,filters={}){
 const rows=select(records,scope,filters).map(measure);
 return [...Map.groupBy(rows,r=>JSON.stringify([r.provider,r.model,r.strategy,r.agent,r.prompt]))].map(([key,group])=>{
  const successes=group.filter(x=>x.success);
  const cost=mean(group.map(x=>x.costUSD));
  return {group:JSON.parse(key),samples:group.length,verified:successes.length,
   firstPass:mean(group.map(x=>Number(x.firstPass))),defects:mean(group.map(x=>x.defects)),
   remediations:mean(group.map(x=>x.cycles)),interventions:mean(group.map(x=>x.interventions)),
   verifiedMs:mean(successes.map(x=>x.durationMs)),
   costPerSuccess:cost==null||!successes.length?null:cost*group.length/successes.length};
 });
}
// Derive counts only from the Feature already loaded under Workspace authorization.
// Superseded heads can be ordinary edits, so do not count them as remediation.
function history(feature,filters={}){
 const scope={projectId:feature.parent_project_id,featureId:feature.id};
 if(!scope.projectId||!scope.featureId)return [];
 const rows=[];
 for(const intent of Object.values(feature.content.jobs??{})){
  const integration=intent.integration;
  if(!integration?.qa)continue;
  const gate=feature.content.approvals?.[intent.gate1];
  const revisions=[...integration.qaHistory??[],integration.qa];
  const provider=integration.providerId;
  const {model,strategy}=integration.destination??{};
  for(const [index,q] of revisions.entries()){
   const at=q.startedAt??gate?.at;
   const merge=feature.content.merges?.[intent.job.work_package.id];
   const verified=merge?.proof?.verified&&merge.proof.head===q.head&&merge.postMerge==='passed';
   rows.push({...scope,at,provider,model,strategy,agent:'develop',index,verified,
    replay:Boolean(q.evidence),failed:Boolean(q.failedPhase||q.assessment?.status==='failed'),
    defects:q.assessment?.findings?.filter(f=>f.kind==='defect').length,
    elapsed:verified?number(Date.parse(merge.at)-Date.parse(gate?.at)):null});
   for(const a of q.assessment?.results??[]){
    rows.push({...scope,at,provider:a.executor.provider,model:a.model,strategy:a.executor.strategy,
     agent:a.role,prompt:a.prompt,index,failed:a.status==='failed',defects:a.findings?.filter(f=>f.kind==='defect').length});
   }
  }
 }
 const selected=select(rows,scope,filters);
 return [...Map.groupBy(selected,r=>JSON.stringify([r.provider,r.model,r.strategy,r.agent,r.prompt]))].map(([group,items])=>{
  const [provider,model,strategy,agent,prompt]=JSON.parse(group);
  const initial=items.filter(i=>agent==='develop'&&i.index===0&&(i.failed||i.replay));
  return {provider,model,strategy,agent,prompt,revisions:items.length,failed:items.filter(i=>i.failed).length,
   defects:mean(items.map(i=>i.defects)),firstReplay:mean(initial.map(i=>Number(i.replay))),
   verified:items.filter(i=>i.verified).length,mergeMs:mean(items.filter(i=>i.verified).map(i=>i.elapsed))};
 });
}
module.exports={comparison,compare,trends,history};
