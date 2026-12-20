'use strict';
// Additive project-content contract. Callers serialize mutations using the
// existing project transaction/row lock and save() audit mechanism.
const {createHash}=require('node:crypto');
const {foundationAttemptMs}=require('./request-budgets.cjs');
const canonical=v=>Array.isArray(v)?v.map(canonical):v&&typeof v==='object'?Object.fromEntries(Object.keys(v).sort().map(k=>[k,canonical(v[k])])):v;
const hash=v=>createHash('sha256').update(JSON.stringify(canonical(v))).digest('hex');
const fail=m=>{throw Error('Foundation: '+m);};
const required=(v,m)=>v||fail(m);
const enabled=p=>!!p.content.foundationExecution;
const active=p=>enabled(p)&&process.env.AUTO_PM_FOUNDATION_EXECUTION==='1';
function state(p){return required(p.content.foundationExecution,'project is not enrolled');}
function actor(who){return required(typeof who==='string'&&who.trim()&&who!=='automation'&&who!=='workspace'&&who,'named human reviewer required');}
function path(v){
 if(typeof v!=='string'||!v||v.includes('\\')||v.startsWith('/')||v.includes(':')||v.split('/').some(x=>!x||x==='.'||x==='..')||v.includes('\0'))fail('bounded repository-relative path required');
 return v;
}
function matches(file,glob){
 path(file);path(glob);
 const pattern=glob.split('**').map(part=>part.split('*').map(s=>s.replace(/[.+?^${}()|[\]\\]/g,'\\$&')).join('[^/]*')).join('.*');
 return new RegExp('^'+pattern+'$').test(file);
}
function affected(policy,files){
 return policy.mappings.filter(m=>files.some(file=>m.paths.some(glob=>matches(file,glob))&&!(m.exclusions||[]).some(e=>matches(file,e.path)))).map(m=>m.requirement);
}
function quality(policy,fixtures){
 const passed=new Set();let unrelated=false;
 for(const fixture of fixtures){
  const got=affected(policy,fixture.files).sort(),expected=[...fixture.expected].sort();
  if(hash(got)!==hash(expected))fail('mutation fixture did not trigger intended requirements');
  if(!expected.length)unrelated=true;else for(const id of expected)passed.add(id);
 }
 if(!unrelated||!policy.mappings.every(m=>passed.has(m.requirement)))fail('complete representative mutation fixtures required');
 return {policyHash:hash({...policy,mutationEvidence:undefined}),fixtureHash:hash(fixtures),passedRequirements:[...passed].sort(),unrelatedFeaturePassed:true};
}
function graph(projectId,nodes,edges){
 const ids=new Map();
 for(const n of nodes){
  if(ids.has(n.id)||!n.id||n.projectId!==projectId||!['foundation','feature'].includes(n.kind))fail('invalid node identity/ownership');
  if(n.kind==='foundation'&&!['initial','remediation'].includes(n.purpose))fail('Foundation purpose required');
  ids.set(n.id,n);
 }
 for(const n of nodes){
  if(n.unresolvedHardPrerequisites?.length)fail('mandatory unresolved prerequisites require resolution');
  if(n.parent){const parent=ids.get(n.parent);if(!parent||parent.kind!==n.kind||parent.purpose!==n.purpose)fail('invalid executable child ownership/kind');if(n.executable&&parent.executable)fail('choose atomic story or separately executable tasks');}
 }
 const hard=edges.filter(e=>e.hard===true),next=new Map(nodes.filter(n=>n.executable).map(n=>[n.id,[]]));
 for(const e of hard){
  const from=ids.get(e.producer),to=ids.get(e.consumer);
  if(!from||!to||from.id===to.id)fail('unresolved/self prerequisite');
  if(to.kind==='foundation'&&from.kind==='feature')fail('Foundation cannot depend on blocked feature work');
  if(!['interface','contract','artifact','policy','integration'].includes(e.type)||!e.evidence?.revision||!e.evidence.reference||!e.evidence.reason)fail('revision-bound hard-edge evidence required');
  if(next.has(from.id)&&next.has(to.id))next.get(from.id).push(to.id);
  for(const child of nodes.filter(n=>n.parent===to.id&&n.executable))if(!hard.some(v=>v.producer===from.id&&v.consumer===child.id&&v.type===e.type))fail('executable child must inherit external prerequisites');
 }
 const visiting=new Set(),done=new Set();
 function visit(id){if(visiting.has(id))fail('executable dependency cycle');if(done.has(id))return;visiting.add(id);for(const child of next.get(id)||[])visit(child);visiting.delete(id);done.add(id);}
 for(const id of next.keys())visit(id);
 return hash({nodes:nodes.map(({receipt,integration,closed,localId,...scope})=>scope),edges:hard});
}
function coverage(policy){
 if(policy.matcherVersion&&policy.matcherVersion!=='foundation-coverage-v1')fail('coverage matcher semantics require reviewed mutation fixtures');
 actor(policy.owner);actor(policy.reviewer);
 if(!policy.requirements?.length||!policy.checks?.length)fail('coverage requirements/checks required');
 if(new Set(policy.requirements.map(r=>r.id)).size!==policy.requirements.length||new Set(policy.checks.map(c=>c.id)).size!==policy.checks.length)fail('unique coverage requirement/check identities required');
 for(const r of policy.requirements.filter(r=>r.mandatory)){
  const m=policy.mappings?.find(m=>m.requirement===r.id);
  if(!m?.paths?.length||!m.checks?.length||m.checks.some(id=>!policy.checks.some(c=>c.id===id&&c.required)))fail('mandatory requirement lacks required coverage/checks');
 }
 for(const c of policy.checks.filter(c=>c.required))if(!policy.mappings.some(m=>m.checks.includes(c.id)))fail('required check has no coverage');
 for(const m of policy.mappings){if(!policy.requirements.some(r=>r.id===m.requirement))fail('unknown covered requirement');for(const p of m.paths)path(p);for(const e of m.exclusions||[]){if(!e.reason||!e.path)fail('unjustified coverage exclusion');path(e.path);}}
 for(const source of ['build','dependency','runtime','schema','contracts']){
  const config=policy.configuration?.[source];if(!config?.paths?.length&&!config?.inapplicableReason)fail('shared '+source+' configuration coverage required');
  for(const p of config?.paths||[]){path(p);if(!policy.mappings.some(m=>m.paths.includes(p)))fail('shared configuration must trigger mapped revalidation');}
 }
 for(const contract of policy.contracts||[]){path(contract.path);if(!['json:json-v1','file:bytes-v1'].includes(contract.type+':'+contract.canonicalizer)||!/^[0-9a-f]{64}$/.test(contract.approved_hash||''))fail('reproducible typed contract hash required');}
 const digest=hash({...policy,mutationEvidence:undefined});
 if(policy.mutationEvidence?.policyHash!==digest||!policy.mappings.every(m=>policy.mutationEvidence.passedRequirements?.includes(m.requirement))||policy.mutationEvidence.unrelatedFeaturePassed!==true)fail('coverage mutation quality gate required');
 return digest;
}
function prepare(p,input,who,now=Date.now()){
 actor(who);if(enabled(p))fail('project already enrolled; preserve canonical EP-00');
 if(!input.repositoryId||input.repositories?.length>1)fail('one repository required');
 for(const name of ['owner','backup','operator','administrator'])if(!input.roles?.[name]?.id||!input.roles[name].route)fail('reachable '+name+' required');
 if(input.roles.owner.route===input.roles.backup.route)fail('independent backup routing required');
 if(!input.checkpoint||!input.dryRun||!input.provenance)fail('checkpoint, dry run and approval provenance required before freeze');
 const s={version:1,root:'EP-00',repositoryId:input.repositoryId,roles:input.roles,state:'Pending',epoch:1,generation:0,
  migration:{state:'prepared',preparedAt:now,checkpoint:input.checkpoint,dryRun:input.dryRun,provenance:input.provenance,journal:[],receipts:{}},
  nodes:[],edges:[],approvals:{},operations:{},validations:[],invalidations:[],waivers:[],escalations:{},family:{attempts:{},inconclusive:0,firstInconclusive:null,remediations:[]}};
 p.content.foundationExecution=s;return s;
}
function escalate(s,reason,now){
 if(s.escalations[reason]?.resolved){const {history,...episode}=s.escalations[reason];s.escalations[reason]={history:[...(history||[]),episode],reason,firstRaised:now,assignee:reason==='migration-held'?s.roles.operator.id:s.roles.owner.id,acknowledgement:null,lastNotification:null,deliveryAttempts:0};}
 s.escalations[reason]??={reason,firstRaised:now,assignee:reason==='migration-held'?s.roles.operator.id:s.roles.owner.id,acknowledgement:null,lastNotification:null,deliveryAttempts:0};
 return s.escalations[reason];
}
function migration(p,action,who,now=Date.now()){
 const s=state(p),m=s.migration;actor(who);
 if(who!==s.roles.operator.id&&!(who===s.roles.administrator.id&&s.roles.operator.unavailable))fail('assigned migration operator or available administrator fallback required');
 if(action==='freeze'){
  if(m.state!=='prepared'||m.fencePending)fail('prepare mappings and verify the Runner fence before freeze');
  m.state='frozen';m.startedAt=now;m.deadline=require('./timeout-policy.cjs').expiry('foundation.migration',now);
 }else if(action==='hold'||(m.state==='frozen'&&require('./timeout-policy.cjs').expired('foundation.migration',m.deadline,now))){
  m.state='held';m.mappingsActive=false;m.heldSince=escalate(s,'migration-held',now).firstRaised;m.journal.push({action:'deactivated-shadow-mappings',at:now});
 }else if(action==='activate'){
  if(m.state!=='frozen'||require('./timeout-policy.cjs').expired('foundation.migration',m.deadline,now)||!m.verified||!m.effectFencesVerified||!m.metadataProtectionVerified)fail('verified migration/fences/metadata protection required');
  m.state='active';m.mappingsActive=true;m.heldClearedAt=now;
  if(s.escalations['migration-held'])s.escalations['migration-held'].resolved={actor:who,at:now,reason:'Verified mapping, protection and fence activation'};
 }else if(action==='rollback'){
  // Retain identities, receipts and the safety hold; operator must separately
  // prove repaired mappings and fences before reactivation.
  m.journal.push({action:'rollback',at:now,actor:who});m.state='held';m.mappingsActive=false;m.heldSince=escalate(s,'migration-held',now).firstRaised;
 }else fail('unsupported migration transition');
 return m;
}
function approve(p,packageId,revision,who,now=Date.now()){
 const s=state(p);actor(who);const node=required(s.nodes.find(n=>n.id===packageId),'unknown package');
 if(node.revision!==revision)fail('review current exact scope revision');
 graph(p.id,s.nodes,s.edges);
 const approval={packageId,revision,actor:who,provenance:'human',at:now};s.approvals[packageId]=approval;return approval;
}
function gate(p,wp){
 const s=state(p);
 if(!active(p)||s.migration.state!=='active')fail('Migration held — operator action required');
 if(s.configurationBlocker)fail(s.configurationBlocker.reason);
 for(const id of [s.root,wp]){
  const n=required(s.nodes.find(n=>n.id===id),'canonical approved scope missing');
  const a=s.approvals[id];
  if(a?.provenance!=='human'||a.revision!==n.revision||n.receipt?.revision!==n.revision||!n.receipt.verified)fail('human scope approval and verified publication required');
 }
 if(s.drift?.length)fail('managed projection drift requires manual resolution');
 return s;
}
function candidate(p,input,now=Date.now()){
 const s=gate(p,'EP-00');
 if(!/^[0-9a-f]{40}([0-9a-f]{24})?$/.test(input.sha)||input.repositoryId!==s.repositoryId)fail('exact single-repository candidate required');
 const policyHash=coverage(s.coverage);
 const inputs=hash({...input,policyHash,epoch:s.epoch});
 if(s.candidate?.inputs===inputs)return s.candidate;
 if(s.candidate&&!s.candidate.resultRecorded&&(s.candidate.running||s.operations[s.candidate.key]?.lifecycleId&&s.operations[s.candidate.key].state!=='succeeded'))inconclusive(s,now);
 const key=hash([p.id,s.root,input.sha,s.graphRevision,inputs,s.epoch,++s.generation]);
 s.candidate={...input,policyHash,graphRevision:s.graphRevision,budgetRound:s.family.acceptedSuites||0,inputs,epoch:s.epoch,generation:s.generation,key,running:false};
 s.operations[key]??={key,state:'pending',candidate:structuredClone(s.candidate)};
 s.state=s.validations.length?'Revalidating':'Validating';return s.candidate;
}
function inconclusive(s,now){s.family.inconclusive++;if(s.family.firstInconclusive===null){s.family.firstInconclusive=now;s.family.wallBudgetMs=Math.max(30*60000,4*s.expectedRuntimeMs);}}
function exhausted(s,now){
 const e=s.family.extension;
 if(e&&now<e.deadline&&e.used<=e.attempts)return false;
 const wall=require('./timeout-policy.cjs').get('foundation.family')??s.family.wallBudgetMs??null;
 return s.family.inconclusive>=(s.family.maxConsecutive||6)||(s.family.authorizedDeadline&&now>=s.family.authorizedDeadline)||(wall!==null&&s.family.firstInconclusive!==null&&now-s.family.firstInconclusive>=wall);
}
const attemptKey=c=>hash([c.sha,c.policyHash,c.budgetRound||0]);
const attemptCount=(s,c)=>s.family.attempts[attemptKey(c)]||0;
function validationHold(p,now=Date.now()){
 const s=state(p),c=s.candidate,e=s.family.extension,extended=e&&now<e.deadline&&e.used<e.attempts,count=c?attemptCount(s,c):0;
 const held=!!(s.escalations['validation-budget']&&!s.escalations['validation-budget'].resolved||exhausted(s,now)||count>=3&&!extended||e&&e.used>=e.attempts);
 if(s.escalations['validation-diagnosis']&&!s.escalations['validation-diagnosis'].resolved)return true;
 if(held)escalate(s,'validation-budget',now);return held;
}
function supersede(p,now=Date.now()){
 const s=state(p),c=s.candidate;
 if(c&&!c.resultRecorded&&(c.running||s.operations[c.key]?.lifecycleId)){inconclusive(s,now);c.resultRecorded=true;}
 if(c){c.running=false;c.inputs=null;}s.generation++;validationHold(p,now);
}
function attempt(p,now=Date.now()){
 const s=gate(p,'EP-00'),c=required(s.candidate,'candidate required');
 if(c.epoch!==s.epoch)fail('candidate epoch superseded');
 const reviewed=require('./request-budgets.cjs').foundationAttemptMs(s.expectedRuntimeMs);
 const budgetMs=Math.min(reviewed,require('./timeout-policy.cjs').get('foundation.attempt')??reviewed);
 const key=attemptKey(c),count=attemptCount(s,c);
 const extension=s.family.extension,extended=extension&&now<extension.deadline&&extension.used<extension.attempts;
 if(validationHold(p,now))fail('bounded validation budget exhausted');
 if(c.running)fail('validation already running');
 if(extended)extension.used++;
 s.family.attempts[key]=count+1;c.running=true;c.startedAt=now;c.timeoutAt=budgetMs===null?null:now+budgetMs;
 c.activeAttempt=hash([c.key,count+1]);
 c.resultRecorded=false;
 s.attemptHistory??={};s.attemptHistory[c.activeAttempt]={key:c.activeAttempt,candidateKey:c.key,sha:c.sha,policyHash:c.policyHash,epoch:c.epoch,generation:c.generation,startedAt:now,timeoutAt:c.timeoutAt,state:'running'};
 return {...c,attempt:count+1};
}
function revoke(p,reach,now=Date.now()){
 const s=state(p);
 if(!reach.repositoryId||reach.repositoryId!==s.repositoryId||!reach.reason)fail('invalidation reach required');
 if(reach.kind==='feature'&&reach.foundationImpact===false){s.featureDefects??=[];s.featureDefects.push({...reach,at:now});return s;}
 s.invalidations.push({...reach,at:now,epoch:++s.epoch});s.state='Revoked';s.assurance=null;
 if(s.candidate)s.candidate.running=false;
 for(const w of s.waivers)w.invalidatedAt=now;
 return s;
}
function result(p,receipt,now=Date.now()){
 const s=state(p),c=s.candidate;
 if(!c||receipt.key!==c.key||receipt.epoch!==s.epoch||receipt.generation!==s.generation||receipt.activeAttempt!==c.activeAttempt||!c.running){s.lateEvidence??={};s.lateEvidence[hash(receipt)]={receipt:structuredClone(receipt),receivedAt:now,accepted:false};return {accepted:false,reason:'superseded'};}
 c.running=false;
 c.resultRecorded=true;
 s.attemptHistory??={};s.attemptHistory[c.activeAttempt]={...(s.attemptHistory[c.activeAttempt]||{}),state:'completed',completedAt:now,result:structuredClone(receipt),resultHash:hash(receipt)};
 const checks=s.coverage.checks.filter(x=>x.required).map(check=>receipt.checks?.find(r=>r.id===check.id)||{id:check.id,outcome:'inconclusive'});
 if(checks.some(x=>!['pass','product_failure','infrastructure','flake','inconclusive'].includes(x.outcome)))fail('unknown validation classification');
 const inconclusiveChecks=checks.some(x=>['infrastructure','flake','inconclusive'].includes(x.outcome));
 const expired=require('./timeout-policy.cjs').expired('foundation.attempt',c.timeoutAt,now)||exhausted(s,now);
 const failures=checks.filter(x=>x.outcome==='product_failure');
 const waived=failures.every(x=>s.waivers.some(w=>w.check===x.id&&w.sha===c.sha&&w.epoch===s.epoch&&w.expiry>now&&!w.invalidatedAt));
 if(!expired&&failures.length&&!waived){s.failedEvidence={...receipt,at:now};revoke(p,{repositoryId:s.repositoryId,commit:c.sha,reason:'confirmed required product failure',requirements:failures.map(x=>s.coverage.checks.find(check=>check.id===x.id)?.requirementId||x.id)},now);return {accepted:false,reason:'defect'};}
 if(inconclusiveChecks||expired){c.needsConfirmation=true;inconclusive(s,now);if(checks.some(x=>x.outcome!=='pass'&&x.retryable===false))escalate(s,'validation-diagnosis',now);if(exhausted(s,now)||attemptCount(s,c)>=3)escalate(s,'validation-budget',now);return {accepted:false,reason:'inconclusive'};}
 // A fail-then-pass/flake needs two consecutive passes at exactly this SHA.
 if(c.needsConfirmation&&!c.confirmed){c.confirmed=true;return {accepted:false,reason:'confirmation_required'};}
 s.validations.push({...structuredClone(c),at:now,validationSourceSha:c.sha,checks,assurance:failures.length?'Waived':'Fully validated',recoveryOf:s.invalidations.map(i=>i.epoch)});
 s.family.acceptedSuites=(s.family.acceptedSuites||0)+1;
 s.state='Ready';s.assurance=failures.length?'Waived':'Fully validated';s.family.inconclusive=0;s.family.firstInconclusive=null;s.family.wallBudgetMs=null;
 s.family.extension=null;s.family.authorizedDeadline=null;s.family.maxConsecutive=6;
 s.operations[c.key].state='succeeded';return {accepted:true,assurance:s.assurance};
}
function waiver(p,input,who,now=Date.now()){
 const s=state(p);actor(who);
 const check=s.failedEvidence?.checks?.find(x=>x.id===input.check);
 if(check?.outcome!=='product_failure'||!input.reason||!(input.expiry>now)||input.sha!==s.failedEvidence.sha||s.failedEvidence.policyHash!==coverage(s.coverage)||s.failedEvidence.graphRevision!==s.graphRevision)fail('only an evidenced conclusive product failure of the same approved scope/check configuration may be waived');
 const w={...input,actor:who,epoch:s.epoch,at:now};s.waivers.push(w);return w;
}
function remediation(p,node,who,now=Date.now()){
 const s=state(p);actor(who);
 if(!node.title?.trim()||!(node.scope||node.description)?.trim())fail('reviewed remediation title and scope required');
 if(!s.failedEvidence)fail('no confirmed failure requiring implementation');
 if(s.family.remediations.length>=2){escalate(s,'remediation-cap',now);fail('remediation cap reached');}
 if(s.family.remediations.some(r=>!r.complete))fail('one active remediation cap reached');
 if(node.kind!=='foundation'||node.purpose!=='remediation'||node.root!=='EP-00')fail('linked Foundation remediation required');
 graph(p.id,[...s.nodes,node],s.edges);s.nodes.push(node);s.family.remediations.push({id:node.id,complete:false});s.state='Building';return node;
}
function sweep(p,now=Date.now()){
 const s=state(p);
 if(s.migration.state==='frozen'&&require('./timeout-policy.cjs').expired('foundation.migration',s.migration.deadline,now))migration(p,'hold',s.roles.operator.id,now);
 if(s.candidate?.running&&(require('./timeout-policy.cjs').expired('foundation.attempt',s.candidate.timeoutAt,now)||exhausted(s,now))){s.candidate.running=false;s.candidate.resultRecorded=true;s.candidate.needsConfirmation=true;if(s.attemptHistory?.[s.candidate.activeAttempt])Object.assign(s.attemptHistory[s.candidate.activeAttempt],{state:'timed_out',completedAt:now});inconclusive(s,now);if(exhausted(s,now))escalate(s,'validation-budget',now);}
 const current=s.validations.filter(v=>v.epoch===s.epoch&&v.sha===s.candidate?.sha).at(-1);
 const validWaivers=current&&current.checks.filter(c=>c.outcome==='product_failure').every(c=>s.waivers.some(w=>w.check===c.id&&w.sha===current.sha&&w.epoch===s.epoch&&w.expiry>now&&!w.invalidatedAt));
 if(s.assurance==='Waived'&&!validWaivers){s.assurance=null;s.state='Revalidating';s.generation++;if(s.candidate){s.candidate.inputs=null;s.candidate.running=false;}}
 const notifications=[];
 for(const e of Object.values(s.escalations).filter(e=>!e.resolved)){
  const age=now-e.firstRaised;e.ageMs=age;
  const role=s.roles.owner.unavailable||s.roles.backup.unavailable||e.reason==='migration-held'&&s.roles.operator.unavailable?'administrator':age>=24*3600000?'administrator':!e.acknowledgement&&age>=4*3600000?'backup':e.reason==='migration-held'?'operator':'owner';
  e.assignee=s.roles[role].id;
  if(!s.roles[role].route||s.roles[role].unavailable)s.configurationBlocker??={reason:'No reachable authorized Foundation escalation actor',since:now,role};
  e.deliveries??={};const targets=e.reason==='migration-held'?[...new Set(['operator',role])]:[role];let next=Infinity;
  for(const target of targets){
   const person=s.roles[target];if(person.unavailable)continue;
   const interval=target==='operator'&&e.reason==='migration-held'?3600000:4*3600000,delivery=e.deliveries[target]||{},due=(delivery.lastNotification??e.firstRaised-interval)+interval;
   next=Math.min(next,due);
   if(now>=due&&(!delivery.retryAt||now>=delivery.retryAt)&&(delivery.attempts||0)<5)notifications.push({reason:e.reason,route:person.route,assignee:person.id,deliverySlot:target,due});
  }
  e.nextNotification=Number.isFinite(next)?next:null;
 }
 return {state:s.state,assurance:s.assurance,notifications};
}
function eligible(p,wp,proof,now=Date.now()){
 const s=gate(p,wp),node=s.nodes.find(n=>n.id===wp);
 if(node.kind==='foundation')return {epoch:s.epoch,kind:'foundation'};
 return verifiedReadiness(s,proof,now);
}
function verifiedReadiness(s,proof,now=Date.now()){
 if(s.state==='Revoked'||proof.targetRevoked||proof.conflict)fail('delivery target requires recovery/reconciliation');
 const v=s.validations.filter(v=>v.sha===proof.base&&v.epoch===s.epoch).at(-1);
 if(!v||!proof.ancestryVerified||!proof.outputIntegrityVerified)fail('verified exact-base readiness required');
 const retainedAge=require('./timeout-policy.cjs').get('foundation.retainedAge');
 if(retainedAge!==null&&now-v.at>retainedAge||!Number.isInteger(proof.firstParentLag)||proof.firstParentLag<0||Math.max(proof.firstParentLag,proof.validationLag||0)>(s.retainedCommitLimit??20))fail('retained validation exceeded age/lag bounds');
 if(v.assurance==='Waived'&&!v.checks.filter(c=>c.outcome==='product_failure').every(c=>s.waivers.some(w=>w.check===c.id&&w.sha===v.sha&&w.epoch===s.epoch&&w.expiry>now&&!w.invalidatedAt)))fail('waiver expired');
 if(s.invalidations.some(i=>!proof.unaffectedInvalidations?.includes(i.epoch)&&!v.recoveryOf?.includes(i.epoch)))fail('invalidation reach requires explicit recovery/reach evidence');
 const expiries=v.assurance==='Waived'?v.checks.filter(c=>c.outcome==='product_failure').map(c=>Math.min(...s.waivers.filter(w=>w.check===c.id&&w.sha===v.sha&&w.epoch===s.epoch&&w.expiry>now&&!w.invalidatedAt).map(w=>Math.ceil(w.expiry)-1))):[];
 const validUntil=Math.min(retainedAge===null?Infinity:v.at+retainedAge,...expiries);
 return {epoch:s.epoch,kind:'feature',base:v.sha,assurance:v.assurance,validUntil:Number.isFinite(validUntil)?validUntil:null};
}
module.exports={hash,enabled,active,state,path,matches,affected,quality,graph,coverage,prepare,migration,approve,gate,candidate,attempt,result,revoke,waiver,remediation,sweep,eligible,verifiedReadiness,validationHold,supersede,attemptCount};
