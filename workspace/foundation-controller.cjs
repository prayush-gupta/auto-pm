'use strict';
const f=require('./foundation-execution.cjs');
const {projectTransaction}=require('./planning-modes.cjs');
const {save}=require('./journey.cjs');
const {stableId}=require('./bootstrap/publication.cjs');

async function runner(method,path,body,{timeoutMs}={}){
 const cfg=require('./runtime.cjs').current();
 if(!cfg.runnerToken)throw Error('Foundation Runner binding required');
 const budgets=require('./request-budgets.cjs'),budget=timeoutMs??(path==='validate'?budgets.foundation.minAttemptMs:budgets.foundation.controlMs);
 const response=await require('./http-client.cjs').fetch(cfg.runnerUrl+'/v1/foundation/'+path,{method,
  headers:{Authorization:'Bearer '+cfg.runnerToken,'Content-Type':'application/json'},redirect:'error',
  ...(body?{body:JSON.stringify(body)}:{}),timeoutMs:budget,idleTimeoutMs:budget,signal:require("./timeout-policy.cjs").signal("workspace.foundation-controller.request.1",budget)});
 return require('./runner-response.cjs').read(response,path);
}
const trackerProject=p=>String(p.content.openProject?.id||p.content.settings?.openProjectId||'');
// Older unparented jobs retain their original numeric Runner fence. New
// enrollments carry the Feature identity even when siblings use one tracker.
const authorityPath=p=>'authority/'+trackerProject(p)+(p.parent_project_id?'?feature_id='+encodeURIComponent(p.id):'');
const validationChecks=data=>data.checks.map(check=>({id:check.id,outcome:check.passed?'pass':['product_failure','infrastructure','flake','inconclusive'].includes(check.classification)?check.classification:'inconclusive',...(check.retryable===undefined?{}:{retryable:check.retryable})}));
async function load(db,id,lock=false){const p=(await db.query('SELECT * FROM pm_workspace.features WHERE id=$1'+(lock?' FOR UPDATE':''),[id])).rows[0];if(!p)throw Error('Unknown Foundation project');return p;}
async function architectureBaseline(db,p,adapters,artifactId){
 let value;
 if(adapters.architecture)value=await adapters.architecture(p,artifactId);
 else if(artifactId&&artifactId!==p.content.bootstrap?.manifest?.id){
  value=(await db.query(`SELECT b.* FROM pm_planning.bootstrap_artifacts b JOIN pm_planning.bootstrap_attempts a ON a.id=b.attempt_id JOIN pm_planning.bootstrap_runs r ON r.id=a.run_id WHERE b.id=$1 AND r.project_id=$2 AND b.logical_id='stack-manifest' AND a.status IN ('awaiting_approval','approved')`,[artifactId,p.id])).rows[0];
  if(value){await require('./bootstrap/state.cjs').fresh(db,p.id,value.attempt_id);require('./bootstrap/contracts.cjs').validateManifest(value.content,p.id);}
 }else value=await require('./bootstrap/state.cjs').approved(db,p.id,'stack-manifest');
 if(!value?.content||value.id!==(artifactId||p.content.bootstrap?.manifest?.id))throw Error('Exact architecture candidate and check configuration required');return value;
}
async function enqueueProjection(db,p){
 const s=f.state(p);if(!s.milestone)return;
 const projection={epoch:s.epoch,generation:s.generation,state:s.state,assurance:s.assurance||null,migrationState:s.migration.state,driftHash:f.hash(s.drift||[])},key=stableId(f.hash([p.id,'foundation-projection',projection]));
 await db.query(`INSERT INTO pm_workspace.lifecycle_operations(id,project,actor,kind,request_key,input)
  VALUES($1,$2,'foundation-reconciler','project-bootstrap',$3,$4)
  ON CONFLICT(project,actor,kind,request_key) DO NOTHING`,[stableId('operation:'+key),p.id,key,{foundationProjection:projection}]);
}
function assigned(s,who,roles=['owner','backup','administrator']){if(!who||!roles.some(role=>s.roles[role].id===who))throw Error('Assigned Foundation actor required');}
function scopeRevision(node,edges){
 const {receipt,integration,closed,revision,localId,...scope}=node;
 return f.hash({version:'foundation-scope-v1',scope,hardPrerequisites:edges.filter(e=>e.hard&&e.consumer===node.id).sort((a,b)=>f.hash(a).localeCompare(f.hash(b)))});
}
function proposedGraph(p,input){return f.graph(p.id,input.nodes.map(node=>({...node,revision:scopeRevision(node,input.edges)})),input.edges);}
async function previewCutover(db,id,adapters={}){
 const p=await load(db,id),publication=require('./planning-v2/publication.cjs'),owned=(await db.query('SELECT wp_id FROM pm_workspace.package_links WHERE project=$1 ORDER BY wp_id',[id])).rows;
 const call=adapters.tracker||publication.client({featureId:id}),mappings=[];
 for(const row of owned){
  const actual=await call('GET','/api/v3/work_packages/'+row.wp_id),baseline=publication.baseline(actual);
  if(String(baseline.project)!==trackerProject(p))throw Error('Existing tracker ownership mismatch');
  mappings.push({trackerId:actual.id,baseline,observedHash:f.hash(baseline),binding:p.content.bootstrap?.workPackages?.[row.wp_id]||null,approvalProvenance:'requires exact human confirmation unless independently verified'});
 }
 const preview={projectId:id,projectVersion:p.version,contentHash:f.hash(p.content),mappings};return {...preview,hash:f.hash(preview)};
}
async function hold(p,call){
 const project=trackerProject(p);if(!/^[1-9][0-9]*$/.test(project))throw Error('Bound tracker project required');
 const current=await call('GET',authorityPath(p));
 const receipt=await call('PUT',authorityPath(p),{expected_epoch:current.epoch,enabled:false,reason:'Workspace Foundation transition'});
 if(f.enabled(p))f.state(p).runnerEpoch=receipt.epoch;
 return receipt;
}
// Every mutation first fences Runner while holding the existing project row
// lock. If persistence fails, Runner stays held; a retry/reconciler repairs it.
async function mutate(pool,id,who,action,change,{runner:call=runner,now=Date.now(),authorize,requiresFence=()=>true}={}){
 return projectTransaction(pool,async db=>{
  const p=await load(db,id,true);
  if(authorize)authorize(p);
  const authority=requiresFence(p)?await hold(p,call):null;
  const value=await change(p,db,now);
  const s=f.state(p);if(authority){s.runnerEpoch=authority.epoch;s.authorityHeld=true;}
  s.reconcileRequestedAt=now;
  await save(db,p,who,'Foundation '+action,{epoch:s.epoch,generation:s.generation,runnerEpoch:s.runnerEpoch});
  await enqueueProjection(db,p);
  return {value,state:s};
 });
}
async function release(pool,id,{runner:call=runner}={}){
 return projectTransaction(pool,async db=>{
  const p=await load(db,id,true),s=f.state(p);
  // A held/revoked target can never be made executable merely by a timer.
  if(!f.active(p)||s.migration.state!=='active'||s.drift?.length||s.state==='Revoked')return {held:true};
  const current=await call('GET',authorityPath(p));
  if(current.epoch===s.runnerEpoch&&current.enabled&&!s.authorityHeld)return {held:false,epoch:current.epoch,replay:true};
  if(current.epoch!==s.runnerEpoch||current.enabled)throw Error('Runner authority requires reconciliation');
  const next=await call('PUT',authorityPath(p),{expected_epoch:current.epoch,enabled:true,reason:'Current Workspace Foundation scope authority'});
  s.runnerEpoch=next.epoch;s.authorityHeld=false;
  await save(db,p,'foundation-reconciler','Released current Foundation authority',{runnerEpoch:next.epoch,epoch:s.epoch});
  return {held:false,epoch:next.epoch};
 });
}
async function command(pool,id,who,action,input={},adapters={}){
 if(process.env.AUTO_PM_FOUNDATION_EXECUTION!=='1'&&action==='prepare')throw Error('Foundation execution is disabled');
 if(action==='prepare'){
  const prepared=await projectTransaction(pool,async db=>{
   const p=await load(db,id,true),now=adapters.now??Date.now();
   if(!input.roles||who!==input.roles.operator?.id)throw Error('Named migration operator must prepare cutover');
   if(f.enabled(p)){
    const s=f.state(p);if(s.migration.prepareRequestHash!==f.hash(input))throw Error('Existing enrollment must be repaired without reserving another EP-00');return {state:s,replay:true};
   }
   if(input.repositoryId!==p.content.settings?.repositoryId)throw Error('Use the bound single project repository');
   for(const [role,route] of Object.entries(input.roles)){
    const person=(await db.query('SELECT role,enabled FROM pm_workspace.users WHERE login=$1',[route.id])).rows[0];
    if(!person?.enabled||role==='administrator'&&person.role!=='admin')throw Error('Reachable authorized '+role+' account required');
    if(route.route!=='in-app:'+route.id&&!adapters.notify)throw Error('Configure a supported authorized notification channel');
   }
   const preview=await previewCutover(db,p.id,adapters);
   if(input.dryRun?.hash!==preview.hash)throw Error('Review a current dry-run mapping before preparing the checkpoint');
   const checkpoint={projectVersion:p.version,bootstrap:structuredClone(p.content.bootstrap||{}),approvals:structuredClone(p.content.approvals||{})};
   const state=f.prepare(p,{...input,checkpoint,dryRun:preview,provenance:input.provenance},who,now);
   state.authorityHeld=true;state.migration.fencePending=true;state.migration.prepareRequestHash=f.hash(input);
   await save(db,p,who,'Prepared additive Foundation checkpoint',{root:state.root,dryRunHash:preview.hash,fencePending:true});return {state};
  });
  if(!prepared.state.migration.fencePending)return {...prepared,value:prepared.state.migration};
  // Persist enrollment/checkpoint first: a lost fence acknowledgement must
  // leave a labelled recoverable hold, never an orphan Runner-only freeze.
  return mutate(pool,id,who,'prepared-fence',p=>{f.state(p).migration.fencePending=false;return f.state(p).migration;},{...adapters,authorize:p=>assigned(f.state(p),who,['operator','administrator'])});
 }
 return mutate(pool,id,who,action,async(p,db,now)=>{
  const s=f.state(p);
  if(action==='scope'){
   const nodes=structuredClone(input.nodes),edges=structuredClone(input.edges);
   for(const node of nodes){
    node.revision=scopeRevision(node,edges);
    const previous=s.nodes.find(n=>n.id===node.id);
    if(previous?.receipt)node.receipt=structuredClone(previous.receipt);else delete node.receipt;
    if(previous?.integration&&previous.revision===node.revision)node.integration=structuredClone(previous.integration);else delete node.integration;
   }
   if(nodes.filter(n=>n.id==='EP-00'&&n.kind==='foundation'&&n.purpose==='initial'&&!n.executable).length!==1)throw Error('One canonical substantive EP-00 scope required');
   if(s.nodes.some(n=>n.receipt&&!nodes.some(v=>v.id===n.id&&v.receipt?.trackerId===n.receipt.trackerId)))throw Error('Preserve published identities');
   const revision=f.graph(p.id,nodes,edges);
   if(input.revision&&input.revision!==revision)throw Error('Scope revision mismatch');
   const initial=values=>values.filter(n=>n.kind==='foundation'&&n.purpose==='initial').map(n=>({id:n.id,revision:n.revision}));
   if((s.nodes.find(n=>n.id==='EP-00')?.closed||s.validations.length)&&f.hash(initial(s.nodes))!==f.hash(initial(nodes)))throw Error('Established EP-00 scope requires linked remediation');
   const material=s.graphRevision!==revision;s.nodes=nodes;s.edges=edges;s.graphRevision=revision;
   if(!material)return {revision,softOnly:true};
   s.epoch++;s.generation++;s.assurance=null;
   for(const w of s.waivers)w.invalidatedAt=now;
   return {revision};
  }
  if(action==='approve')return f.approve(p,input.packageId,input.revision,who,now);
  if(action==='review-executable-scope'){
   const node=s.nodes.find(n=>n.id===input.packageId),publication=require('./planning-v2/publication.cjs'),call=adapters.tracker||publication.client({featureId:id});
   if(!node?.executable||!node.receipt)throw Error('Published executable scope required');
   if(node.kind==='foundation'&&node.purpose==='initial'&&s.validations.length)throw Error('Established Foundation changes require linked remediation');
   const row=await call('GET','/api/v3/work_packages/'+node.receipt.trackerId),baseline=publication.baseline(row);
   if(String(row.lockVersion)!==String(input.revision)||['project','type','parent','subject'].some(k=>f.hash(baseline[k])!==f.hash(node.receipt.baseline[k])))throw Error('Reload the exact owned story; resolve identity/hierarchy drift separately');
   const snapshot=await require('./grooming-tasks.cjs').snapshot({tracker:call,workPackageId:row.id,projectId:Number(trackerProject(p))});
   if(!snapshot.criteria.length||f.hash(input.criteria)!==f.hash(snapshot.criteria))throw Error('Review the current frozen acceptance criteria');
   const policy=input.basePolicy;
   if(!input.scopeConfirmed||!policy?.scope_complete||!policy.contracts_complete||policy.repository_id!==s.repositoryId||policy.branch!==(p.content.settings.baseBranch||'main')||![...(policy.read_paths||[]),...(policy.write_paths||[])].length)throw Error('Explicit complete read/write/typed-contract base policy review required');
   for(const name of [...policy.read_paths,...policy.write_paths])f.path(name);
   node.basePolicy=structuredClone(policy);node.approvedCriteria=structuredClone(snapshot.criteria);node.taskPlanHash=snapshot.plan_hash||null;
   const receipt=node.receipt;node.revision=scopeRevision(node,s.edges);delete node.integration;
   const metadata='Auto-PM canonical metadata: '+JSON.stringify({kind:node.kind,purpose:node.purpose,root:'EP-00',revision:node.revision});
   const description=(row.description?.raw||'').split(/\r?\n/).filter(line=>!line.startsWith('Auto-PM canonical metadata: ')&&!line.startsWith('Auto-PM-ID: ')).join('\n').trim()+'\n\n'+metadata+'\n\n'+publication.marker(node.localId);
   await call('PATCH','/api/v3/work_packages/'+row.id,{lockVersion:row.lockVersion,description:{format:'markdown',raw:description}});
   const verified=await call('GET','/api/v3/work_packages/'+row.id);if(verified.description?.raw!==description)throw Error('Reviewed scope projection did not verify');
   node.receipt={...receipt,revision:node.revision,lockVersion:verified.lockVersion,baseline:publication.baseline(verified),at:now};
   s.approvals[node.id]={packageId:node.id,revision:node.revision,actor:who,provenance:'human',at:now};s.graphRevision=f.graph(p.id,s.nodes,s.edges);
   s.drift=(s.drift||[]).filter(d=>d.packageId!==node.id);f.supersede(p,now);
   return {revision:node.revision,criteria:node.approvedCriteria};
  }
  if(action==='adopt'){
   if(who!==s.roles.operator.id||!input.reason)throw Error('Operator-reviewed mapping reason required');
   const node=s.nodes.find(n=>n.id===input.packageId),publication=require('./planning-v2/publication.cjs'),call=adapters.tracker||publication.client({featureId:id});
   if(!node||s.approvals[node.id]?.provenance!=='human'||s.approvals[node.id].revision!==node.revision)throw Error('Review exact mapped scope before adoption');
   if(node.receipt&&node.receipt.trackerId!==input.trackerId)throw Error('Preserve canonical tracker identity');
   const recorded=s.migration.dryRun.mappings.find(m=>m.trackerId===input.trackerId);
   if(!recorded)throw Error('Existing package must be in the reviewed dry-run mapping');
   const actual=await call('GET','/api/v3/work_packages/'+input.trackerId),baseline=publication.baseline(actual);
   if(f.hash(baseline)!==recorded.observedHash||input.observedHash!==recorded.observedHash)throw Error('Tracker changed after the reviewed dry run; preserve concurrent edits');
   const types=await publication.collection(call,'/api/v3/projects/'+trackerProject(p)+'/types'),matches=types.filter(t=>t.name.toLowerCase()===(node.executable?'user story':'epic'));
   if(matches.length!==1)throw Error('Verify the destination type before adoption');
   const oldMarker=(actual.description?.raw||'').match(/^Auto-PM-ID: ([a-f0-9-]{36})$/m)?.[1];
   if(oldMarker&&node.localId&&oldMarker!==node.localId)throw Error('Preserve the published logical UUID');
   const localId=oldMarker||node.localId||stableId(p.id+':foundation:'+node.id),description=[node.scope||node.description||'Foundation evidence and validation scope','Auto-PM canonical metadata: '+JSON.stringify({kind:node.kind,purpose:node.purpose,root:'EP-00',revision:node.revision}),publication.marker(localId)].join('\n\n');
   const parentId=node.parent?s.nodes.find(n=>n.id===node.parent)?.receipt?.trackerId:node.kind==='foundation'&&node.executable?s.nodes.find(n=>n.id==='EP-00')?.receipt?.trackerId:null;
   if(node.parent&&!parentId)throw Error('Map the parent first');
   await call('PATCH','/api/v3/work_packages/'+actual.id,{lockVersion:actual.lockVersion,subject:node.id==='EP-00'?'EP-00 — Foundation':node.title,description:{format:'markdown',raw:description},_links:{type:{href:'/api/v3/types/'+matches[0].id},parent:{href:parentId?'/api/v3/work_packages/'+parentId:null}}});
   const verified=await call('GET','/api/v3/work_packages/'+actual.id);
   const observed=publication.baseline(verified);
   if(verified.description?.raw!==description||String(observed.project)!==trackerProject(p)||observed.type!==matches[0].id||observed.parent!==(parentId||null)||observed.subject!==(node.id==='EP-00'?'EP-00 — Foundation':node.title))throw Error('Adoption read-back failed; remain held and reconcile');
   node.localId=localId;node.receipt={trackerId:verified.id,revision:node.revision,verified:true,lockVersion:verified.lockVersion,baseline:publication.baseline(verified),at:now};
   s.migration.receipts[node.id]=structuredClone(node.receipt);s.migration.journal.push({action:'adopted',packageId:node.id,trackerId:verified.id,previous:baseline,receipt:node.receipt,actor:who,reason:input.reason,at:now});return node.receipt;
  }
  if(action==='coverage'){
   if(who!==input.policy?.owner)throw Error('Architecture coverage owner must sign');
   const architecture=await architectureBaseline(db,p,adapters,input.manifestId),policy=structuredClone(input.policy);
   for(const requirement of architecture.content.foundationRequirements.filter(r=>r.mandatory))if(!policy.requirements?.some(r=>r.id===requirement.id&&r.mandatory))throw Error('Mandatory architecture requirement is omitted from coverage');
   for(const check of architecture.content.acceptanceCriteria){
    if(check.required&&!policy.checks?.some(c=>f.hash(c)===f.hash(check)))throw Error('Review the exact required architecture check configuration');
    const file=check.type==='file'&&architecture.content.files?.[check.file_ref];
    if(check.required&&file&&!policy.mappings?.some(m=>m.checks.includes(check.id)&&m.paths.some(glob=>f.matches(file,glob))))throw Error('Required file check lacks effective path coverage');
   }
   policy.baselineId=architecture.id;policy.baselineHash=f.hash(architecture.content);policy.matcherVersion='foundation-coverage-v1';policy.mutationEvidence=f.quality(policy,input.fixtures);
   f.coverage(policy);s.pendingCoverage={policy,hash:f.hash(policy),owner:who,at:now};return s.pendingCoverage;
  }
  if(action==='coverage-review'){
   if(who!==s.pendingCoverage?.policy.reviewer||input.hash!==s.pendingCoverage.hash)throw Error('Named technical reviewer must confirm exact coverage');
   const reviewed={policy:s.pendingCoverage.policy,review:{actor:who,hash:input.hash,at:now},expectedRuntimeMs:input.expectedRuntimeMs};
   require('./request-budgets.cjs').foundationAttemptMs(reviewed.expectedRuntimeMs);
   s.coverageCandidates??={};s.coverageCandidates[reviewed.policy.baselineId]=reviewed;
   if(reviewed.policy.baselineId!==p.content.bootstrap?.manifest?.id){delete s.pendingCoverage;return reviewed;}
   s.coverage=reviewed.policy;s.coverageReview=reviewed.review;s.expectedRuntimeMs=reviewed.expectedRuntimeMs;
   s.family.contractHash??=f.hash({requirements:s.coverage.requirements,checks:s.coverage.checks,contracts:s.coverage.contracts||[]});
   delete s.pendingCoverage;s.epoch++;s.generation++;s.assurance=null;for(const w of s.waivers)w.invalidatedAt=now;return s.coverageReview;
  }
  if(action==='revoke')return f.revoke(p,input,now);
  if(action==='retained-policy'){
   if(who!==s.roles.owner.id||!input.reason||!Number.isFinite(input.ageMs)||input.ageMs<=0||!Number.isInteger(input.commitLimit)||input.commitLimit<0)throw Error('Owner-reviewed retained-base age/lag and reason required');
   s.retainedAgeMs=input.ageMs;s.retainedCommitLimit=input.commitLimit;s.retainedPolicyReview={actor:who,reason:input.reason,at:now};f.supersede(p,now);return s.retainedPolicyReview;
  }
  if(action==='waiver')return f.waiver(p,input,who,now);
  if(action==='remediation'){
   if(input.executable)throw Error('Remediation is a linked Epic; review its executable child scopes separately');
   try{return f.remediation(p,{...input,revision:f.hash(input)},who,now);}catch(error){if(s.escalations['remediation-cap'])return {held:true,reason:error.message};throw error;}
  }
  if(action==='integration'){
   const node=s.nodes.find(n=>n.id===input.packageId);if(!node?.executable||!node.receipt)throw Error('Published executable scope required');
   const gate=p.content.approvals?.[input.gate2];
   if(gate?.gate!=='gate2'||gate.status!=='approved'||String(gate.wp)!==String(node.receipt.trackerId)||gate.head_sha!==input.sha)throw Error('Exact integration-candidate Gate 2 and QA evidence required');
   const criteria=node.approvedCriteria||Object.values(p.content.approvals||{}).find(g=>g.gate==='gate1'&&String(g.wp)===String(node.receipt.trackerId)&&g.status!=='invalidated')?.criteria;
   const qa=adapters.verifyQA?await adapters.verifyQA(p,node,gate):await (adapters.runner||runner)('POST','integration-evidence',{projectId:trackerProject(p),workPackageId:node.receipt.trackerId,sha:input.sha,bundleHash:gate.bundle_hash,evidence:gate.evidence,criteria});
   if(!qa?.verified)throw Error('Accepted exact Runner QA evidence required');
   const proof=await (adapters.runner||runner)('POST','base-proof',{repositoryId:s.repositoryId,base:input.sha,target:input.target,invalidations:s.invalidations});
   if(!proof.ancestryVerified)throw Error('Actual integrated SHA ancestry not verified');
   node.integration={repository_id:s.repositoryId,integration_sha:input.sha,accepted:true,qa,approval:gate.id,readinessEpoch:s.epoch,at:now,actor:who};
   const rem=s.family.remediations.find(r=>r.id===node.parent||r.id===node.id);if(rem)rem.complete=s.nodes.filter(n=>n.executable&&(n.parent===rem.id||n.id===rem.id)).every(n=>n.integration?.accepted);
   return node.integration;
  }
  if(action==='assess-reach'){
   const prior=s.validations.find(v=>v.sha===input.sha&&v.assurance==='Fully validated');if(!prior)throw Error('Fully validated historical baseline required');
   const proof=await (adapters.runner||runner)('POST','base-proof',{repositoryId:s.repositoryId,base:input.sha,target:input.target,invalidations:s.invalidations});
   if(s.invalidations.some(i=>!proof.unaffectedInvalidations.includes(i.epoch)))throw Error('Baseline reach cannot be proven unaffected');
   const rebound={...structuredClone(prior),epoch:s.epoch,reachAssessment:{actor:who,at:now,proof}};s.validations.push(rebound);return rebound;
  }
  if(action==='verify-migration'){
   if(who!==s.roles.operator.id&&!(who===s.roles.administrator.id&&s.roles.operator.unavailable))throw Error('Migration operator or available administrator fallback required');
   try{
   const protection=await (adapters.verifyProtection||require('./foundation-projection-protection.cjs').verify)(p);
   if(!protection?.verified||!protection.reference)throw Error('Tracker metadata protection did not verify');
   f.graph(p.id,s.nodes,s.edges);f.coverage(s.coverage);
   const architecture=await architectureBaseline(db,p,adapters);
   if(s.coverage.baselineId!==architecture.id||s.coverage.baselineHash!==f.hash(architecture.content))throw Error('Coverage belongs to a superseded architecture');
   const owned=(await db.query('SELECT wp_id FROM pm_workspace.package_links WHERE project=$1',[p.id])).rows;
   if(owned.some(row=>!s.nodes.some(n=>String(n.receipt?.trackerId)===String(row.wp_id))))throw Error('Map every managed existing executable package before cutover');
   for(const node of s.nodes){
    if(s.approvals[node.id]?.provenance!=='human'||s.approvals[node.id].revision!==node.revision||!node.receipt?.verified||node.receipt.revision!==node.revision)throw Error('Reviewed exact scope/publication mapping missing');
   }
   const authority=await (adapters.runner||runner)('GET',authorityPath(p));
   if(authority.enabled)throw Error('Runner must remain fenced during migration verification');
   Object.assign(s.migration,{verified:true,effectFencesVerified:true,metadataProtectionVerified:true,protection,
    verifiedFor:f.hash({epoch:s.epoch,graph:s.graphRevision,coverage:f.hash(s.coverage),receipts:s.nodes.map(n=>n.receipt)})});return s.migration;
   }catch(error){
    s.migration.verified=false;s.migration.diagnostics={phase:'mapping-verification',reason:error.message,at:now};
    s.migration.journal.push({action:'verification-failed',at:now,reason:error.message});f.migration(p,'hold',who,now);return {held:true,reason:error.message};
   }
  }
  if(action==='acknowledge'){
   const e=s.escalations[input.reason];if(!e)throw Error('Unknown escalation');e.acknowledgement={actor:who,at:now};return e;
  }
  if(action==='report-unavailable'||action==='restore-actor'){
   if(!s.roles[input.role]||!input.reason)throw Error('Named assigned role and explicit availability evidence required');
   const id=s.roles[input.role].id,person=(await db.query('SELECT enabled FROM pm_workspace.users WHERE login=$1',[id])).rows[0];
   if(action==='restore-actor'&&!person?.enabled)throw Error('Restore an enabled reachable authorized account first');
   for(const role of Object.values(s.roles))if(role.id===id)role.unavailable=action==='report-unavailable'?{actor:who,reason:input.reason,at:now}:null;
   if(action==='restore-actor')delete s.configurationBlocker;f.sweep(p,now);return s.roles[input.role];
  }
  if(action==='retry-notification'){
   const escalation=s.escalations[input.reason];if(!escalation||!input.rationale)throw Error('Reviewed notification delivery repair required');
   for(const delivery of Object.values(escalation.deliveries||{})){delivery.attempts=0;delivery.retryAt=null;}
   escalation.deliveryRepair={actor:who,at:now,reason:input.rationale};return escalation;
  }
  if(action==='extend-budget'){
   if(!input.reason||!Number.isInteger(input.attempts)||input.attempts<1||input.attempts>3||!Number.isFinite(input.durationMs)||input.durationMs<=0||input.durationMs>4*3600000)throw Error('Specific bounded extension required');
   s.family.extensions??=[];s.family.extensions.push({actor:who,at:now,reason:input.reason,prior:{inconclusive:s.family.inconclusive,firstInconclusive:s.family.firstInconclusive,wallBudgetMs:s.family.wallBudgetMs,attempts:structuredClone(s.family.attempts),remediations:structuredClone(s.family.remediations),extension:structuredClone(s.family.extension||null)},attempts:input.attempts,durationMs:input.durationMs});
   // Preserve unresolved history; explicit limits are consumed by the domain.
   s.family.extension={attempts:input.attempts,deadline:now+input.durationMs,used:0};
   for(const reason of ['validation-budget','validation-diagnosis'])if(s.escalations[reason])s.escalations[reason].resolved={actor:who,at:now,reason:input.reason};return s.family.extension;
  }
  if(action==='new-family'){
   const contractHash=f.hash({requirements:s.coverage.requirements,checks:s.coverage.checks,contracts:s.coverage.contracts||[]});
   if(who!==s.roles.owner.id||!input.reason||input.contractHash!==contractHash||contractHash===s.family.contractHash||s.family.remediations.some(r=>!r.complete)||!Number.isInteger(input.maxAttempts)||input.maxAttempts<1||input.maxAttempts>6||!Number.isFinite(input.durationMs)||input.durationMs<=0||input.durationMs>Math.max(30*60000,4*s.expectedRuntimeMs))throw Error('Owner-reviewed genuinely new contract family and specifically bounded linked recovery budget required');
   const previous=structuredClone(s.family);s.previousFamilies??=[];s.previousFamilies.push(previous);
   s.family={id:f.hash([p.id,contractHash,now]),contractHash,previousFamily:previous.id||previous.contractHash,attempts:{},inconclusive:0,firstInconclusive:null,remediations:[],maxConsecutive:input.maxAttempts,authorizedDeadline:now+input.durationMs,authorization:{actor:who,reason:input.reason,at:now},inheritedEscalations:structuredClone(s.escalations)};
   for(const [reason,escalation] of Object.entries(s.escalations))if(['validation-budget','remediation-cap'].includes(reason)&&!escalation.resolved)escalation.resolved={actor:who,at:now,reason:input.reason,newBoundedFamily:s.family.id};
   return s.family;
  }
  if(action==='migration-repair'){
   if(s.migration.state!=='held'||!input.reason)throw Error('Operator-reviewed repair reason required');
   s.migration.journal.push({action:'repair',actor:who,reason:input.reason,at:now});s.migration.state='prepared';s.migration.verified=false;return s.migration;
  }
  if(action==='migration-refresh-dry-run'){
   if(!input.reason)throw Error('Operator-reviewed mapping refresh reason required');
   const preview=await previewCutover(db,p.id,adapters);if(input.hash!==preview.hash)throw Error('Review the current dry-run mapping');
   s.migration.journal.push({action:'refresh-dry-run',actor:who,reason:input.reason,previous:s.migration.dryRun,at:now});s.migration.dryRun=preview;s.migration.verified=false;return preview;
  }
  if(action==='migration-activate'&&s.migration.verifiedFor!==f.hash({epoch:s.epoch,graph:s.graphRevision,coverage:f.hash(s.coverage),receipts:s.nodes.map(n=>n.receipt)}))throw Error('Migration verification was superseded');
  if(action==='migration-rollback'){
   if(!input.reason)throw Error('Operator-reviewed rollback reason required');
   s.migration.journal.push({action:'rollback-review',actor:who,reason:input.reason,at:now});
   p.content.bootstrap=structuredClone(s.migration.checkpoint.bootstrap);
  }
  if(action.startsWith('migration-'))return f.migration(p,action.slice(10),who,now);
  throw Error('Unknown Foundation command');
 },{...adapters,requiresFence:p=>!['coverage','approve','acknowledge'].includes(action)&&!(action==='scope'&&proposedGraph(p,input)===f.state(p).graphRevision)&&!(action==='coverage-review'&&f.state(p).pendingCoverage?.policy.baselineId!==p.content.bootstrap?.manifest?.id),authorize:p=>{
  if(action==='prepare'){if(who!==input.roles?.operator?.id)throw Error('Named migration operator required');return;}
  const s=f.state(p);
  if(action==='coverage-review'&&who===s.pendingCoverage?.policy.reviewer)return;
  assigned(s,who,action.startsWith('migration-')||['verify-migration','adopt'].includes(action)?['operator','administrator']:['owner','backup','administrator']);
 }});
}
async function inspect(pool,id){const p=await load(pool,id);return f.enabled(p)?f.state(p):null;}
async function draftScope(db,id){
 const p=await load(db,id),runs=(await db.query("SELECT * FROM pm_proposal.runs WHERE project=$1 AND state='complete' AND stage IN ('consolidation','stories') ORDER BY created_at DESC",[id])).rows;
 const consolidated=runs.find(r=>r.stage==='consolidation');if(!consolidated)throw Error('Generate the current consolidated delivery plan first');
 await require('./planning-v2/engine.cjs').fresh(db,consolidated);
 const verified=await require('./planning-v2/verified-plan.cjs').load(db,consolidated.id);
 require('./planning-v2/verified-plan.cjs').assertExecutable(verified.validation);
 const nodes=[],edges=[],foundationEpic=consolidated.output.epics.find(e=>(e.storyGuidance||'').includes('Auto-PM Foundation Epic.')||e.memberEpics?.some(m=>(m.storyGuidance||'').includes('Auto-PM Foundation Epic.')));
 const rootLocalId=foundationEpic?.id||stableId(id+':canonical-foundation');
 nodes.push({id:'EP-00',localId:rootLocalId,projectId:id,kind:'foundation',purpose:'initial',title:'Foundation',scope:foundationEpic?[foundationEpic.purpose,...(foundationEpic.scope||[])].join('\n'):'Validate the existing integrated system against the complete reviewed Foundation suite.',executable:false});
 for(const epic of consolidated.output.epics){
  const foundation=epic===foundationEpic,parent=foundation?'EP-00':epic.id;
  if(!foundation)nodes.push({id:epic.id,localId:epic.id,projectId:id,kind:'feature',title:epic.title,scope:[epic.purpose,...(epic.scope||[])].join('\n'),executable:false});
  const stories=runs.find(r=>r.stage==='stories'&&r.parent===consolidated.id&&r.snapshot.parentRevision===consolidated.revision&&r.snapshot.epic?.id===epic.id);
  if(!stories)continue;
  for(const story of stories.output.stories){
   nodes.push({id:story.id,localId:story.id,parent,projectId:id,kind:foundation?'foundation':'feature',...(foundation?{purpose:'initial'}:{}),title:story.title,scope:story.outcome,executable:true,
    requirementIds:story.requirementIds||[],...(!foundation&&consolidated.snapshot.sharedFoundation?
    {sharedFoundation:consolidated.snapshot.sharedFoundation}:{}),approvedCriteria:story.acceptanceCriteria?.map((text,i)=>({id:'AC-'+(i+1),text})),
    basePolicy:{repository_id:p.content.settings.repositoryId,branch:p.content.settings.baseBranch||'main',reference:p.content.settings.baseSha,scope_complete:false,contracts_complete:false,read_paths:[],write_paths:[],contracts:[]}});
   for(const edge of verified.validation.edges.filter(e=>e.consumer===story.id))edges.push(structuredClone(edge));
  }
 }
 for(const node of verified.validation.nodes.filter(n=>!n.executable))nodes.push(structuredClone(node));
 return {source:{runId:consolidated.id,revision:consolidated.revision},nodes,edges};
}
async function publish(pool,id,who,adapters={}){
 const call=adapters.tracker||require('./planning-v2/publication.cjs').client({featureId:id});
 const publication=require('./planning-v2/publication.cjs');
 const initial=await inspect(pool,id);assigned(initial,who);
 // Each receipt commits independently. A failed later node/relation does not
 // roll back identities already projected to the tracker.
 for(const proposed of initial.nodes.filter(node=>!node.superseded)){
  await mutate(pool,id,who,'publish-package',async(p,db,now)=>{
   const s=f.state(p),node=s.nodes.find(n=>n.id===proposed.id);
   if(node.receipt)await require('./story-substitutions.cjs').admission(db,p.id,node.receipt.trackerId);
   f.graph(p.id,s.nodes,s.edges);
   if(s.approvals[node.id]?.provenance!=='human'||s.approvals[node.id].revision!==node.revision)throw Error('Human approval of exact scope required before publication');
   const project=trackerProject(p),localId=node.localId||stableId(p.id+':foundation:'+node.id),marker=publication.marker(localId);
   const filters=encodeURIComponent(JSON.stringify([{status:{operator:'*',values:[]}}]));
   const inventory=await publication.collection(call,'/api/v3/projects/'+project+'/work_packages?pageSize=100&filters='+filters);
   const matches=inventory.filter(row=>(row.description?.raw||'').split(/\r?\n/).includes(marker));
   if(matches.length>1)throw Error('Duplicate canonical tracker identity requires manual resolution');
   if(node.id==='EP-00'&&!matches.length&&inventory.some(row=>/^EP-00\b/.test(row.subject)||/Auto-PM Foundation Epic\./.test(row.description?.raw||'')))throw Error('Existing canonical Foundation must be mapped in the reviewed migration dry run; refusing duplicate EP-00');
   const types=await publication.collection(call,'/api/v3/projects/'+project+'/types');
   const typeName=node.executable?'user story':'epic',typesFound=types.filter(t=>t.name.toLowerCase()===typeName);
   if(typesFound.length!==1)throw Error('Enable exactly one '+typeName+' type');
   const description=[node.scope||node.description||'Foundation evidence and validation scope',
    'Auto-PM canonical metadata: '+JSON.stringify({kind:node.kind,purpose:node.purpose,root:'EP-00',revision:node.revision}),marker].join('\n\n');
   const parentId=node.parent?s.nodes.find(n=>n.id===node.parent)?.receipt?.trackerId:node.kind==='foundation'&&node.executable?s.nodes.find(n=>n.id==='EP-00')?.receipt?.trackerId:null;
   if(node.parent&&!parentId)throw Error('Publish the approved parent before its executable children');
   const expected={subject:node.id==='EP-00'?'EP-00 — Foundation':node.title,description:{format:'markdown',raw:description},
    _links:{project:{href:'/api/v3/projects/'+project},type:{href:'/api/v3/types/'+typesFound[0].id},...(parentId?{parent:{href:'/api/v3/work_packages/'+parentId}}:{})}};
   let row=matches[0];
   if(node.receipt){row=await call('GET','/api/v3/work_packages/'+node.receipt.trackerId);if(row.id!==matches[0]?.id)throw Error('Published identity/marker drift');}
   if(!row)row=await call('POST','/api/v3/work_packages',expected);
   row=await call('GET','/api/v3/work_packages/'+row.id);
   const expectedDescription=node.receipt?.revision===node.revision?node.receipt.baseline.description:description;
   if(row.subject!==expected.subject||row.description?.raw!==expectedDescription||row._links.project.href!==expected._links.project.href||row._links.type.href!==expected._links.type.href||(row._links.parent?.href||null)!==(expected._links.parent?.href||null))throw Error('Projection drift: preserve external edits and reconcile manually');
   node.localId=localId;node.receipt={trackerId:row.id,revision:node.revision,verified:true,lockVersion:row.lockVersion,baseline:publication.baseline(row),at:node.receipt?.at??now};
   s.migration.receipts[node.id]=structuredClone(node.receipt);s.migration.journal.push({action:'confirmed-publication',id:node.id,trackerId:row.id,revision:node.revision,at:now});
   p.content.bootstrap??={};p.content.bootstrap.workPackages??={};p.content.bootstrap.workPackages[row.id]={kind:node.kind,purpose:node.purpose,root:'EP-00',localId:node.id,isEpic:!node.executable,manifestId:p.content.bootstrap.manifest?.id,
    ...(node.kind==='feature'&&p.content.bootstrap.approvedArtifacts?.['shared-foundation-prerequisite']?
     {sharedFoundation:p.content.bootstrap.approvedArtifacts['shared-foundation-prerequisite'].content}:{})};
   if(node.executable){p.content.items??={};p.content.items['foundation:'+node.id]={id:row.id,title:row.subject,type:'User Story',revision:String(row.lockVersion),description:row.description.raw};}
   const owner=(await db.query('SELECT project FROM pm_workspace.package_links WHERE wp_id=$1',[row.id])).rows[0];
   if(owner&&owner.project!==p.id)throw Error('Published package belongs to another project');
   await db.query('INSERT INTO pm_workspace.package_links(wp_id,project) VALUES($1,$2) ON CONFLICT DO NOTHING',[row.id,p.id]);
   return node.receipt;
  },adapters);
 }
 return mutate(pool,id,who,'publish-relations',async(p,db)=>{
  const s=f.state(p),milestone=await require('./bootstrap/readiness.cjs').milestone(db,p,call);
  const priorManaged=s.managedRelations||[];s.milestone={id:milestone.id};s.managedRelations=[];
  const edges=s.edges.filter(e=>e.hard).map(e=>({from:s.nodes.find(n=>n.id===e.producer).receipt.trackerId,to:s.nodes.find(n=>n.id===e.consumer).receipt.trackerId}));
  for(const n of s.nodes.filter(node=>!node.superseded)){if(n.kind==='feature')edges.push({from:milestone.id,to:n.receipt.trackerId});else if(!n.executable)edges.push({from:n.receipt.trackerId,to:milestone.id});}
  for(const edge of edges){
   for(const id of [edge.from,edge.to])await require('./story-substitutions.cjs').admission(db,p.id,id);
   const prior=priorManaged.find(r=>r.from===edge.from&&r.to===edge.to),expected={...edge,...(prior?.type?{type:prior.type}:{}),...(prior?.delay===undefined?{}:{delay:prior.delay})};
   const [receipt]=await require('./planning-v2/prerequisite-relations.cjs').verify(call,[expected],{write:true});
   s.managedRelations.push({...expected,id:receipt.relationId,type:expected.type||'blocks'});
  }
  return {milestoneId:milestone.id,relations:s.managedRelations};
 },adapters);
}
async function verifyProjection(node,tracker){
 const observed=require('./planning-v2/publication.cjs').baseline(await tracker('GET','/api/v3/work_packages/'+node.receipt.trackerId));
 if(String(observed.id)!==String(node.receipt.trackerId)||!node.receipt.baseline||['subject','description','parent','project','type'].some(k=>f.hash(observed[k]??null)!==f.hash(node.receipt.baseline[k]??null)))
  throw Error('Current managed projection drift requires manual resolution');
}
async function admission(db,p,workPackage,{base,target,policy,runner:call=runner,tracker:track,now=Date.now()}={}){
 const s=f.state(p),node=s.nodes.find(n=>String(n.receipt?.trackerId)===String(workPackage)||n.id===String(workPackage));
 if(!node)throw Error('Foundation package ownership missing');
 if(node.superseded||!node.executable)throw Error('This managed scope is non-executable or superseded');
 f.gate(p,node.id);
 if(s.coverage?.baselineId!==p.content.bootstrap?.manifest?.id)throw Error('Coverage and architecture baseline require current review');
 const publication=require('./planning-v2/publication.cjs'),tracker=track||publication.client({featureId:p.id});
 await verifyProjection(node,tracker);
 if(!s.migration.protection?.observed?.some(row=>row.id===node.receipt.trackerId))throw Error('Verify tracker metadata protection for this published scope');
 for(const edge of (s.managedRelations||[]).filter(e=>e.to===node.receipt.trackerId||e.to===s.milestone?.id)){
  const relations=await publication.collection(tracker,'/api/v3/work_packages/'+edge.from+'/relations');
  if(!require('./planning-v2/prerequisite-relations.cjs').matches(relations,edge))throw Error('Current managed prerequisite relation drift requires manual resolution');
 }
 if(s.authorityHeld||!s.runnerEpoch)throw Error('Foundation Runner authority is held');
 const selected=base||p.content.settings?.baseSha,current=target||(await call('POST','repository-state',{repositoryId:s.repositoryId,branch:p.content.settings?.baseBranch||'main'})).sha;
 const prerequisiteEdges=s.edges.filter(e=>e.hard&&e.consumer===node.id);
 const required=[];
 for(const edge of prerequisiteEdges){
  const producer=s.nodes.find(n=>n.id===edge.producer);
  if(s.approvals[producer.id]?.provenance!=='human'||s.approvals[producer.id].revision!==producer.revision||!producer.receipt?.verified)throw Error('Prerequisite scope approval/publication missing');
  if(edge.type==='artifact'||edge.type==='policy'||edge.type==='contract'){
   if(producer.artifactPredicate?.approved!==true||producer.artifactPredicate.revision!==edge.evidence.revision)throw Error('Approved document/contract prerequisite missing');
  }else{
   if(!producer.integration?.accepted||!producer.integration.qa||!producer.integration.approval)throw Error('Closed-but-unintegrated prerequisite');
   required.push({...producer.integration,scopeId:producer.id,requirementIds:producer.requirementIds||[]});
  }
 }
 const basePolicy=policy||node.basePolicy;
 if(!basePolicy)throw Error('Human-reviewed scope/base policy required');
 if(basePolicy.branch!==(p.content.settings?.baseBranch||'main')||basePolicy.repository_id!==s.repositoryId)throw Error('Review the current repository/branch base policy');
 if(node.approvedCriteria){
  const current=await require('./grooming-tasks.cjs').snapshot({tracker,workPackageId:Number(workPackage),projectId:Number(trackerProject(p))});
  if(f.hash(current.criteria)!==f.hash(node.approvedCriteria)||(current.plan_hash||null)!==node.taskPlanHash)throw Error('Executable criteria/task plan changed; review current scope');
 }
 const validation=s.validations.filter(v=>v.sha===selected&&v.epoch===s.epoch).at(-1);
 const proof=await call('POST','base-proof',{repositoryId:s.repositoryId,base:selected,target:current,validatedSource:validation?.validationSourceSha||validation?.sha,
  policy:{...basePolicy,prerequisites:required},epoch:s.epoch,invalidations:s.invalidations,recoveries:s.validations.filter(v=>v.epoch===s.epoch&&v.recoveryOf?.length)});
 let readiness={epoch:s.epoch,kind:'foundation'};
 if(node.kind==='feature')readiness=f.eligible(p,node.id,{...proof,outputIntegrityVerified:true},now);
 return {...readiness,runnerEpoch:s.runnerEpoch,packageId:node.id,base:selected,proof};
}
async function drift(pool,id,adapters={}){
 const call=adapters.tracker||require('./planning-v2/publication.cjs').client({featureId:id}),publication=require('./planning-v2/publication.cjs');
 return projectTransaction(pool,async db=>{
  const p=await load(db,id,true),s=f.state(p),findings=[];
  for(const n of s.nodes.filter(n=>n.receipt)){
   try{
    const wp=await call('GET','/api/v3/work_packages/'+n.receipt.trackerId),observed=publication.baseline(wp),baseline=n.receipt.baseline;
    for(const field of ['subject','description','parent','project','type'])if(f.hash(observed[field])!==f.hash(baseline[field]))findings.push({packageId:n.id,field,expected:baseline[field],observed:observed[field],lockVersion:wp.lockVersion});
   }catch(error){findings.push({packageId:n.id,reason:'projection unavailable',error:error.message});}
  }
  for(const edge of s.managedRelations||[]){
   const rows=await publication.collection(call,'/api/v3/work_packages/'+edge.from+'/relations');
   if(!require('./planning-v2/prerequisite-relations.cjs').matches(rows,edge))findings.push({relation:edge.id,reason:'managed hard relation drift'});
  }
  if(findings.length){const receipt=await hold(p,adapters.runner||runner);s.runnerEpoch=receipt.epoch;s.authorityHeld=true;}
  s.drift=findings;await save(db,p,'foundation-reconciler','Checked managed Foundation projection',{findings});await enqueueProjection(db,p);return findings;
 });
}
async function queue(pool,id,candidateInput,submit,adapters={}){
 return mutate(pool,id,'foundation-reconciler','candidate',async(p,db,now)=>{
  const s=f.state(p);
  if(s.nodes.filter(n=>n.kind==='foundation').some(n=>s.approvals[n.id]?.provenance!=='human'||s.approvals[n.id].revision!==n.revision||!n.receipt?.verified||n.receipt.revision!==n.revision)||s.family.remediations.some(r=>!r.complete)){
   s.state='Building';return {held:true,reason:'reviewed Foundation/remediation scope and verified publication/completion required'};
  }
  // Tracker closure only wakes this check. Integration receipts, not closure,
  // establish completion of every executable Foundation node.
  if(s.nodes.filter(n=>n.kind==='foundation'&&n.executable).some(n=>!n.integration?.accepted||!n.integration.qa||!n.integration.approval)){
   s.state='Building';return {held:true,reason:'implementation integration incomplete'};
  }
  const prerequisites=s.nodes.filter(n=>n.kind==='foundation'&&n.executable).map(n=>({...n.integration,scopeId:n.id,requirementIds:n.requirementIds||[]}));
  // Recovery validation evaluates the whole repaired system. This proves every
  // integrated output exists; only its conclusive suite can clear invalidation.
  if(prerequisites.length)await (adapters.runner||runner)('POST','base-proof',{repositoryId:s.repositoryId,base:candidateInput.sha,target:candidateInput.sha,prerequisites});
  const c=f.candidate(p,candidateInput,now),record=s.operations[c.key];
  if(record.state==='succeeded'||c.running)return {operationId:record.lifecycleId,replay:true};
  if(f.validationHold(p,now))return {held:true,reason:'bounded validation budget exhausted'};
  const next=f.attemptCount(s,c)+1,key=stableId(c.key+':attempt:'+next);
  const op=await submit(p.id,'foundation-reconciler','project-bootstrap',key,{foundationExecution:{key:c.key,attempt:next}},db);
  c.resultRecorded=false;
  s.operations[c.key].lifecycleId=op.operationId;return op;
 },{...adapters,requiresFence:()=>false});
}
async function execute(pool,id,input,adapters={}){
 const call=adapters.runner||runner;
 const begin=await projectTransaction(pool,async db=>{
  const p=await load(db,id,true),s=f.state(p);
  if(input.key!==s.candidate?.key)return {superseded:true};
  if(s.operations[input.key]?.state==='succeeded')return {duplicate:true};
  const next=f.attemptCount(s,s.candidate)+1;
  if(input.attempt&&input.attempt!==next)return {superseded:true};
  let receipt;
  try{receipt=f.attempt(p);}catch(error){await save(db,p,'foundation-reconciler','Held Foundation validation',{error:error.message});return {held:true,error:error.message};}
  await save(db,p,'foundation-reconciler','Started exact Foundation validation',{key:receipt.key,epoch:receipt.epoch,generation:receipt.generation});
  return {receipt,manifestId:p.content.bootstrap?.manifest?.id,manifestHash:s.coverage.baselineHash};
 });
 if(!begin.receipt)return begin;
 let evidence;
 try{
  const data=await call('POST','validate',{project_id:id,manifest_id:begin.manifestId,commit:begin.receipt.sha,candidate_key:begin.receipt.key,attempt_token:begin.receipt.activeAttempt,epoch:begin.receipt.epoch,generation:begin.receipt.generation},{timeoutMs:begin.receipt.timeoutAt===null?undefined:begin.receipt.timeoutAt-begin.receipt.startedAt});
  if(data.commit!==begin.receipt.sha||data.manifestHash!==begin.manifestHash)throw Error('Validation result commit/check configuration identity mismatch');
  evidence={...begin.receipt,evidence:data,checks:validationChecks(data)};
 }catch(error){evidence={...begin.receipt,error:error.message,checks:[]};}
 return mutate(pool,id,'foundation-reconciler','validation-result',p=>f.result(p,evidence),adapters);
}
async function recover(pool,id,adapters={}){
 return projectTransaction(pool,async db=>{
  const p=await load(db,id,true),s=f.state(p),before=f.hash([s.state,s.epoch,s.generation,s.migration.state,s.configurationBlocker]);
  for(const person of Object.values(s.roles)){const account=(await db.query('SELECT enabled FROM pm_workspace.users WHERE login=$1',[person.id])).rows[0];if(!account?.enabled)person.unavailable??={at:adapters.now??Date.now(),reason:'Assigned account is unavailable or disabled'};}
  const call=adapters.runner||runner;
  // Recover an acknowledged Runner result lost between the HTTP response and
  // the Workspace commit; never start a duplicate attempt to retrieve it.
  if(s.candidate?.running&&s.candidate.activeAttempt){
   let receipt;try{receipt=await call('GET','validations/'+s.candidate.activeAttempt);}catch{}
   if(receipt?.state==='completed'){
    const data=receipt.result,candidate=s.candidate;
    if(data?.commit===candidate.sha&&data.manifestHash===s.coverage.baselineHash){
     const held=await hold(p,call);s.runnerEpoch=held.epoch;s.authorityHeld=true;
     f.result(p,{...candidate,evidence:data,checks:validationChecks(data)},adapters.now??Date.now());
    }
   }
  }
  const value=f.sweep(p,adapters.now??Date.now());
  for(const notice of value.notifications){
   const e=s.escalations[notice.reason],now=adapters.now??Date.now();e.deliveries??={};const delivery=e.deliveries[notice.deliverySlot]??={attempts:0};
   // The built-in channel is the authorized application's own durable inbox.
   // Other channels require an explicitly configured adapter; never guess one.
   try{
    if(notice.route==='in-app:'+notice.assignee){
     await db.query('INSERT INTO pm_workspace.events(project,actor,action,detail) VALUES($1,$2,$3,$4)',[id,'foundation-reconciler','Foundation notification',{assignee:notice.assignee,reason:notice.reason,firstRaised:e.firstRaised,ageMs:e.ageMs}]);
    }else if(adapters.notify)await adapters.notify({...notice,idempotencyKey:f.hash([id,notice.reason,notice.deliverySlot,notice.due])});
    else throw Error('Configured authorized notification channel is unavailable');
    delivery.lastNotification=now;delivery.attempts=0;delivery.error=null;delivery.retryAt=null;e.lastNotification=now;e.deliveryError=null;
   }catch(error){delivery.attempts++;delivery.error=error.message;delivery.retryAt=now+Math.min(3600000,30000*2**delivery.attempts);e.deliveryError=error.message;}
  }
  if(before!==f.hash([s.state,s.epoch,s.generation,s.migration.state,s.configurationBlocker])){
   const held=await hold(p,adapters.runner||runner);s.runnerEpoch=held.epoch;s.authorityHeld=true;
  }
  let authority;try{authority=await call('GET',authorityPath(p));}catch{}
  if(authority&&(authority.epoch!==s.runnerEpoch||Boolean(authority.enabled)===Boolean(s.authorityHeld))){const held=await hold(p,call);s.runnerEpoch=held.epoch;s.authorityHeld=true;s.authorityRepair={at:adapters.now??Date.now(),reason:'Reconciled interrupted Runner/Workspace authority handoff'};}
  if(authority&&!authority.enabled&&s.authorityHeld&&s.runnerEpoch)s.migration.fencePending=false;
  await save(db,p,'foundation-reconciler','Recovered Foundation state',{state:s.state,epoch:s.epoch});await enqueueProjection(db,p);return {value,state:s};
 });
}
async function deliverProjection(pool,id,input,adapters={}){
 const call=adapters.tracker||require('./planning-v2/publication.cjs').client({featureId:id}),publication=require('./planning-v2/publication.cjs');
 return projectTransaction(pool,async db=>{
  const p=await load(db,id,true),s=f.state(p);
  if(input.epoch!==s.epoch||input.generation!==s.generation||input.state!==s.state||input.assurance!==(s.assurance||null)||input.migrationState!==s.migration.state||input.driftHash!==f.hash(s.drift||[]))return {superseded:true};
  if(!s.milestone)throw Error('Foundation milestone is not published');
  const ready=s.state==='Ready'&&!s.drift?.length&&s.migration.state==='active';
  const statuses=await publication.collection(call,'/api/v3/statuses'),available=statuses.filter(v=>ready?v.isClosed===true&&/^(closed|done|finished)$/i.test(v.name):v.isDefault===true&&!v.isClosed);
  if(available.length!==1)throw Error('Configure one verified Foundation '+(ready?'completion':'open')+' status');
  const row=await call('GET','/api/v3/work_packages/'+s.milestone.id),status='/api/v3/statuses/'+available[0].id;
  const subject='Foundation Ready'+(ready?' — '+s.assurance:''),description='Auto-PM Foundation Ready: '+p.id+'\n\n'+JSON.stringify({state:s.state,assurance:s.assurance||null,epoch:s.epoch,generation:s.generation,candidate:s.candidate?.sha,coverageHash:s.coverage?f.hash(s.coverage):null,waivers:ready&&s.assurance==='Waived'?s.waivers.filter(w=>w.epoch===s.epoch&&w.expiry>Date.now()&&!w.invalidatedAt):[]},null,2);
  if(row.subject!==subject||row.description?.raw!==description||row._links.status?.href!==status){
   await call('PATCH','/api/v3/work_packages/'+row.id,{lockVersion:row.lockVersion,subject,description:{format:'markdown',raw:description},_links:{status:{href:status}}});
   const verified=await call('GET','/api/v3/work_packages/'+row.id);
   if(verified.subject!==subject||verified.description?.raw!==description||verified._links.status?.href!==status)throw Error('Foundation assurance projection did not verify');
  }
  s.milestone.projection={...input,at:Date.now()};await save(db,p,'foundation-reconciler','Verified Foundation assurance projection',input);return {verified:true};
 });
}
async function reconcile(pool,id,submit,adapters={}){
 const call=adapters.runner||runner;
 await recover(pool,id,adapters);
 let p=await load(pool,id),s=f.state(p);
 if(!f.active(p)||s.migration.state!=='active'||!s.coverage||s.escalations['validation-budget']&&!s.escalations['validation-budget'].resolved)return {held:true};
 if((await drift(pool,id,adapters)).length)return {held:true,reason:'projection drift'};
 p=await load(pool,id);s=f.state(p);
 const target=await call('POST','repository-state',{repositoryId:s.repositoryId,branch:p.content.settings?.baseBranch||'main'});
 if(s.state==='Revoked'&&s.failedEvidence&&!s.waivers.some(w=>w.sha===target.sha&&w.epoch===s.epoch&&w.expiry>Date.now())&&(!s.family.remediations.length||s.family.remediations.some(r=>!r.complete)))return {held:true,reason:'reviewed Foundation remediation/recovery required'};
 if(s.candidate?.sha===target.sha&&s.candidate.running)return {running:true};
 const latest=s.validations.filter(v=>v.epoch===s.epoch).at(-1);
 if(latest&&s.state!=='Revoked'){
  let proof;try{proof=await call('POST','base-proof',{repositoryId:s.repositoryId,base:latest.sha,target:target.sha,reference:latest.sha,validatedSource:latest.validationSourceSha||latest.sha,invalidations:s.invalidations,recoveries:s.validations.filter(v=>v.epoch===s.epoch&&v.recoveryOf?.length)});}catch(error){proof={unknown:true,reason:error.message};}
  const fresh=(adapters.now??Date.now())-latest.at<=(s.retainedAgeMs??24*3600000)&&!proof.unknown&&(proof.validationLag??proof.firstParentLag)<=(s.retainedCommitLimit??20);
  if(latest.sha===target.sha&&s.state==='Ready'&&fresh){if(s.authorityHeld)await release(pool,id,adapters);return {ready:true};}
  if(!fresh&&s.state==='Ready'){
   await mutate(pool,id,'foundation-reconciler','validation-freshness',project=>{f.supersede(project,adapters.now??Date.now());f.state(project).state='Revalidating';return {reason:'accepted validation age/lag or ancestry requires a fresh suite'};},{...adapters,requiresFence:()=>false});
   p=await load(pool,id);s=f.state(p);
  }
  if(fresh&&!f.affected(s.coverage,proof.changedPaths||[]).length&&s.coverage.contractsComplete===true){
   const paths=[...s.coverage.mappings.flatMap(m=>m.paths),...Object.values(s.coverage.configuration).flatMap(c=>c.paths||[])];
   let compatible;try{compatible=await call('POST','base-proof',{repositoryId:s.repositoryId,base:target.sha,target:target.sha,policy:{repository_id:s.repositoryId,reference:latest.sha,scope_complete:true,contracts_complete:true,read_paths:paths,write_paths:paths,contracts:s.coverage.contracts||[],prerequisites:[]},invalidations:s.invalidations,recoveries:s.validations.filter(v=>v.epoch===s.epoch&&v.recoveryOf?.length)});}catch{}
   if(compatible){
   await mutate(pool,id,'foundation-reconciler','compatible-candidate',project=>{
    const current=f.state(project);
    if(current.epoch!==s.epoch||current.generation!==s.generation)throw Error('Foundation inputs changed during compatibility proof');
    const candidate=f.candidate(project,{repositoryId:s.repositoryId,sha:target.sha});
    current.validations.push({...structuredClone(latest),...candidate,validationSourceSha:latest.validationSourceSha||latest.sha,at:latest.at,compatibility:compatible});current.operations[candidate.key].state='succeeded';current.state='Ready';current.assurance=latest.assurance;
   },adapters);
   await release(pool,id,adapters);return {compatible:true};
   }
  }
 }
 const queued=await queue(pool,id,{repositoryId:s.repositoryId,sha:target.sha},submit,adapters);
 // New candidate does not revoke an explicitly retained unaffected baseline.
 if(queued.state.state!=='Revoked')await release(pool,id,adapters);
 return queued;
}
async function acceptEvent(pool,id,event,submit){
 if(typeof event.id!=='string'||!event.id||event.id.length>300||!['work_package.closed','integration.accepted','graph.approved','architecture.approved','readiness.revoked','candidate.changed'].includes(event.type))throw Error('Typed Foundation event identity required');
 return projectTransaction(pool,async db=>{
  const p=await load(db,id,true);if(!f.enabled(p))return {required:false};
  const operation=await submit(id,'foundation-reconciler','project-bootstrap',stableId(id+':foundation-event:'+event.id),{foundationReconcile:{eventId:event.id,type:event.type}},db);
  f.state(p).reconcileRequestedAt=Date.now();await save(db,p,'foundation-event','Recorded Foundation reconciliation wakeup',{eventId:event.id,type:event.type,operationId:operation.operationId});return operation;
 });
}
module.exports={runner,load,hold,mutate,release,command,inspect,publish,drift,admission,verifyProjection,queue,execute,recover,reconcile,deliverProjection,previewCutover,draftScope,acceptEvent};
