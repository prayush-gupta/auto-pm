'use strict';
const state=require('./state.cjs');
const {hash,transaction}=require('../planning-modes.cjs');
const {save}=require('../journey.cjs');
const tracker=featureId=>require('../planning-setup.cjs').tracker({featureId});
const foundationHash=m=>hash({...(m.patternBinding?{patternBinding:m.patternBinding}:{}),requirements:m.foundationRequirements,checks:m.acceptanceCriteria,commands:m.commands,targets:m.targets,files:m.files});
async function inspectMilestone(project,call=tracker(project.id)){
 const destination=require('../planning-setup.cjs').destination(project.content);
 if(!destination)throw Error('Bind an OpenProject project before Foundation publication');
 const collect=require('../planning-v2/publication.cjs').collection;
 const marker='Auto-PM Foundation Ready: '+project.id;
 // OpenProject's default collection omits closed work packages. A closed
 // Foundation milestone must remain discoverable on publication/replay.
 const filters=encodeURIComponent(JSON.stringify([{status:{operator:'*',values:[]}}]));
 const rows=await collect(call,'/api/v3/projects/'+destination+'/work_packages?pageSize=100&filters='+filters);
 const matches=rows.filter(r=>(r.description?.raw||'').split(/\r?\n/).includes(marker));
 if(matches.length>1)throw Error('Duplicate Foundation Ready milestones require reconciliation');
 if(matches[0])return {destination,existing:matches[0]};
 const types=await collect(call,'/api/v3/projects/'+destination+'/types');
 const available=types.filter(t=>t.isMilestone===true),preferred=project.content.openProject?.types?.milestone;
 let selected=available.find(t=>t.id===preferred)||(available.length===1?available[0]:null);
 if(!selected){const configured=await require('../project-types.cjs').ensureConfigured(call,destination,{preferredMilestoneId:preferred});selected=(await collect(call,'/api/v3/projects/'+destination+'/types')).find(t=>t.id===configured.milestone&&t.isMilestone===true);}
 if(!selected)throw Error('Platform native Milestone setup failed verification');
 return {destination,type:selected};
}
async function milestone(db,project,call=tracker(project.id)){
 const {destination,existing,type}=await inspectMilestone(project,call);
 if(existing)return existing;
 const marker='Auto-PM Foundation Ready: '+project.id;
 try{
  await call('POST','/api/v3/work_packages',{subject:'Foundation Ready',description:{format:'markdown',raw:marker},
   _links:{project:{href:'/api/v3/projects/'+destination},type:{href:'/api/v3/types/'+type.id}}});
 }catch(error){
  const recovered=(await inspectMilestone(project,call)).existing;
  if(recovered)return recovered;
  throw error;
 }
 const verified=(await inspectMilestone(project,call)).existing;
 if(!verified)throw Error('Verify the Foundation milestone before continuing publication.');
 return verified;
}
async function recordPublished(db,projectId,plan,receipts,call){
 const manifest=await state.approved(db,projectId,'stack-manifest');if(!manifest)return;
 const p=(await db.query('SELECT * FROM pm_workspace.features WHERE id=$1',[projectId])).rows[0];
 p.content.bootstrap??={};
 const shared=plan.run.snapshot.sharedFoundation;
 const localSetup=p.content.bootstrap.approvedArtifacts?.['development-plan']?.content.foundation.length>0;
 const ready=!shared||localSetup?await milestone(db,p,call):null;
 if(ready)p.content.bootstrap.milestoneId=ready.id;
 p.content.bootstrap.workPackages??={};
 const foundation=plan.epic.kind==='foundation'||(plan.epic.storyGuidance||'').includes('Auto-PM Foundation Epic.')||plan.epic.memberEpics?.some(e=>(e.storyGuidance||'').includes('Auto-PM Foundation Epic.'));
 const approvedPlan=await state.approved(db,projectId,'development-plan'),epicIds=[plan.epic.id,...(plan.epic.memberIds||[])];
 const relevant=(foundation?approvedPlan?.content.foundation:approvedPlan?.content.features)||[];
 const componentIds=[...new Set(relevant.filter(i=>foundation||epicIds.includes(require('./publication.cjs').stableId(projectId+':'+i.id))).flatMap(i=>i.componentIds))];
 for(const receipt of receipts){
  const isEpic=receipt.localId===plan.epic.id;
  const storyComponents=plan.stories.find(story=>story.id===receipt.localId)?.componentIds;
  const epicComponents=[...new Set(plan.stories.flatMap(story=>story.componentIds||[]))];
  const boundComponents=storyComponents?.length?storyComponents:isEpic&&epicComponents.length?epicComponents:componentIds;
  p.content.bootstrap.workPackages[String(receipt.trackerId)]={kind:foundation?'foundation':'feature',isEpic,manifestId:manifest.id,epicId:plan.epic.id,localId:receipt.localId,componentIds:boundComponents,...(!foundation&&shared?{sharedFoundation:shared}:{})};
  const linked=(await db.query('SELECT project FROM pm_workspace.package_links WHERE wp_id=$1',[receipt.trackerId])).rows[0];
  if(linked&&linked.project!==projectId)throw Error('Published work package ownership conflicts with another project');
  await db.query('INSERT INTO pm_workspace.package_links(wp_id,project) VALUES($1,$2) ON CONFLICT DO NOTHING',[receipt.trackerId,projectId]);
  if(!isEpic){const actual=await call('GET','/api/v3/work_packages/'+receipt.trackerId);p.content.items??={};p.content.items['bootstrap:'+receipt.localId]={...(p.content.items['bootstrap:'+receipt.localId]||{}),id:actual.id,title:actual.subject,type:'User Story',revision:String(actual.lockVersion)};}
 }
 if(!foundation&&ready){
  const epicReceipt=receipts.find(r=>r.localId===plan.epic.id);
  if(epicReceipt){
   await require('../planning-v2/prerequisite-relations.cjs').verify(call,[{from:Number(ready.id),to:Number(epicReceipt.trackerId),type:'blocks'}],{write:true});
  }
 }
 if(foundation&&ready&&p.content.bootstrap.ready){
  let incomplete=false;
  for(const receipt of receipts){const wp=await call('GET','/api/v3/work_packages/'+receipt.trackerId),status=await call('GET',wp._links.status.href);if(status.isClosed!==true)incomplete=true;}
  if(incomplete){
   p.content.bootstrap.previousReady=p.content.bootstrap.ready;delete p.content.bootstrap.ready;
   const statuses=await require('../planning-v2/publication.cjs').collection(call,'/api/v3/statuses'),initial=statuses.filter(s=>s.isDefault&&!s.isClosed);
   if(initial.length!==1)throw Error('Configure one default open status to reopen Foundation Ready');
   await call('PATCH','/api/v3/work_packages/'+ready.id,{lockVersion:ready.lockVersion,_links:{status:{href:'/api/v3/statuses/'+initial[0].id}}});
   await db.query("UPDATE pm_planning.bootstrap_runs SET lifecycle='foundation' WHERE id=$1",[p.content.bootstrap.runId]);
  }
 }
 await save(db,p,'publication','Bound published work to Foundation baseline',{manifestId:manifest.id,milestoneId:ready?.id??null,receipts});
}
async function admission(db,p,wp,{pinnedManifestId,development=true,base,target,runner,tracker:sharedTracker,repositoryId,baseBranch,gate1,requireExecutionApproval=false}={}){
 delete p.sharedFoundationAdmission;
 delete p.projectFoundationProof;
 const pinnedProof=development&&gate1&&p.content.approvals?.[gate1]?.projectFoundationProof;
 const verifyPin=()=>{
  if(pinnedProof&&pinnedProof!==p.projectFoundationProof)
   throw Error('Foundation dependencies changed. Review a new Gate 1 story revision.');
 };
 await require('../story-substitutions.cjs').admission(db,p.id,wp);
 const foundationExecution=require('../foundation-execution.cjs');
 if(foundationExecution.enabled(p)){
  if(!p.content.bootstrap?.manifest)throw Error('Approve the architecture baseline before Foundation execution');
  const execution=await require('../foundation-controller.cjs').admission(db,p,wp,{base,target});
  p.foundationAdmission=execution;
 }
 if(!p.content.bootstrap?.runId&&!p.content.bootstrap?.manifest){verifyPin();return {required:false};}
 if(!p.content.bootstrap.manifest)throw Error('Approve the project architecture before development execution');
 let manifest=await state.approved(db,p.id,'stack-manifest');
 if(!manifest)throw Error('Approved architecture baseline missing');
 require('./contracts.cjs').validateManifest(manifest.content,p.id);
 const binding=p.content.bootstrap.workPackages?.[String(wp)];
 if(development&&(!binding||binding.invalidatedAt))throw Error('Bootstrap work package lacks an approved architecture binding');
 if(development&&binding.kind!=='foundation'){
  const impact=p.content.bootstrap.approvedArtifacts?.['foundation-documentation']?.content?.pages?.['Foundation Impact'];
  if(impact)p.projectFoundationProof=await require('../project-foundation/runtime.cjs').checkStory(
   db,p,manifest,binding,wp,{base,baseBranch,repositoryId,gate1,requireExecutionApproval});
  const shared=binding.sharedFoundation;
  if((p.content.bootstrap.useSharedFoundation||p.content.bootstrap.approvedArtifacts?.['shared-foundation-prerequisite'])&&!shared)throw Error('Publish the current shared Foundation dependency before execution.');
  if(shared){
   const approvedPrerequisite=await state.approved(db,p.id,'shared-foundation-prerequisite');
   if(!approvedPrerequisite||hash(approvedPrerequisite.content)!==hash(shared))
    throw Error('This work package requires the current approved shared Foundation prerequisite.');
   const status=await require('../shared-foundation.cjs').status(db,p,shared,{base,runner,tracker:sharedTracker});
   if(status.status!=='ready')throw Error(status.reason);
   if(requireExecutionApproval||gate1){
    const approval=Object.hasOwn(p.content.approvals||{},gate1)?p.content.approvals[gate1]:null;
    if(approval?.status!=='approved'||approval.gate!=='gate1'||approval.wp!==String(wp)||
       approval.base_sha!==base||repositoryId&&approval.repository_id!==repositoryId||
       baseBranch&&approval.base_branch!==baseBranch||approval.sharedFoundation?.evidenceRevision!==status.evidenceRevision)
     throw Error('Shared Foundation execution approval is missing or stale. Review the current story revision.');
   }
   p.sharedFoundationAdmission=status;
  }
  const localSetup=p.content.bootstrap.approvedArtifacts?.['development-plan']?.content.foundation.length>0;
  if(!foundationExecution.enabled(p)&&(!shared||localSetup)&&p.content.bootstrap.ready?.manifestId!==manifest.id&&
     p.content.bootstrap.ready?.foundationHash!==foundationHash(manifest.content))throw Error('Foundation Ready is required before feature development');
 }
 verifyPin();
 const gaps=(await db.query(`SELECT f.evidence,d.decision,EXISTS(SELECT 1 FROM pm_planning.operations o WHERE o.project_id=r.project_id AND o.kind='recon_resolution' AND o.status='succeeded' AND o.result_ref->>'findingId'=f.id::text AND o.result_ref->>'artifactId'=$2) AS resolved FROM pm_planning.recon_findings f JOIN pm_planning.recon_runs r ON r.id=f.run_id
 LEFT JOIN pm_planning.recon_decisions d ON d.finding_id=f.id WHERE r.project_id=$1 AND f.evidence->>'origin'='architecture'`,[p.id,manifest.id])).rows;
 if(development&&gaps.some(g=>!g.resolved&&g.decision!=='ignore'&&g.evidence.affectedWorkPackages?.includes(String(wp))))throw Error('Material architecture reconciliation is unresolved for this work package');
 if(pinnedManifestId&&pinnedManifestId!==manifest.id){
  const historical=(await db.query(`SELECT b.* FROM pm_planning.bootstrap_artifacts b JOIN pm_planning.bootstrap_attempts a ON a.id=b.attempt_id JOIN pm_planning.bootstrap_runs r ON r.id=a.run_id
   WHERE b.id=$1 AND b.logical_id='stack-manifest' AND r.project_id=$2 AND a.status='approved'`,[pinnedManifestId,p.id])).rows[0];
  const recon=require('./reconciliation.cjs');
  if(!historical||recon.diff(historical.content,manifest.content).some(change=>recon.affectsBinding(change,binding)))throw Error('Unstarted execution has an incompatible architecture pin; review its current context');
  manifest=historical;
 }
 const selected=new Set(binding?.componentIds?.length?binding.componentIds:manifest.content.components.map(c=>c.id));
 for(const id of selected)for(const dependency of manifest.content.components.find(c=>c.id===id)?.dependsOn||[])selected.add(dependency);
 const context={components:manifest.content.components.filter(c=>selected.has(c.id)),decisions:manifest.content.decisions.filter(d=>d.componentIds.some(id=>selected.has(id))),repositoryStructure:manifest.content.repositoryStructure,
  ...(manifest.content.patternBinding?{patternBinding:manifest.content.patternBinding}:{}),files:manifest.content.files,commands:manifest.content.commands,observability:manifest.content.observability,foundationRequirements:manifest.content.foundationRequirements.filter(r=>selected.has(r.componentId))};
 if(!pinnedManifestId||pinnedManifestId===p.content.bootstrap.manifest.id){
  const retrieved=await require('./retrieval.cjs').retrieve(db,p,context.components.map(c=>c.name).join(' '));
  context.foundationDocumentation=retrieved.passages.slice(0,2).map(r=>({id:r.id,text:r.text.slice(0,1200)}));
 }
 if(Buffer.byteLength(JSON.stringify(context))>24000)throw Error('Applicable architecture context exceeds the execution budget; narrow the work package component scope');
 return {required:true,artifactId:manifest.id,manifestHash:manifest.content_hash,manifestVersion:manifest.content.manifestVersion,context,...(p.sharedFoundationAdmission?{sharedFoundation:p.sharedFoundationAdmission}:{}),...(p.foundationAdmission?{execution:p.foundationAdmission}:{})};
}
async function complete(pool,projectId,manifest,evidence,actor,override,call=tracker(projectId)){
 const db=await pool.connect();
 try{return await transaction(db,async()=>{
  const p=(await db.query('SELECT * FROM pm_workspace.features WHERE id=$1 FOR UPDATE',[projectId])).rows[0];
  if(require('../foundation-execution.cjs').enabled(p))throw Error('Foundation: enrolled readiness requires current candidate/epoch acceptance; legacy completion is disabled');
  const active=await state.approved(db,projectId,'stack-manifest');
  if(active?.id!==manifest.id)throw Error('Foundation validation belongs to an old manifest');
  require('./contracts.cjs').validateManifest(manifest.content,projectId);
  if(evidence.projectId!==projectId||evidence.manifestVersion!==manifest.content.manifestVersion||evidence.manifestHash!==hash(manifest.content))throw Error('Validation evidence identity mismatch');
  const failed=evidence.checks.filter(c=>c.required&&!c.passed);
  if(failed.length&&(!override?.reason||!actor||failed.some(c=>!override.checks?.includes(c.id))))throw Error('Mandatory checks failed; an explicit audited waiver must list each overridden check');
  const questions=await db.query("SELECT id FROM pm_planning.blocker_questions WHERE project_id=$1 AND scope->>'system'='bootstrap' AND state IN ('open','partial','confirmed')",[projectId]);
  if(questions.rowCount)throw Error('Mandatory Foundation questions are unresolved');
  const developmentPlan=await state.approved(db,projectId,'development-plan');
  const implementationRequired=manifest.content.foundationRequirements.some(r=>r.mandatory&&['missing','partial','unknown'].includes(r.discovery));
  if(implementationRequired&&developmentPlan?.content.foundation.length&&!Object.values(p.content.bootstrap.workPackages||{}).some(b=>b.kind==='foundation'&&!b.isEpic&&!b.invalidatedAt))throw Error('Publish and execute the planned Foundation implementation/remediation before Foundation exit');
  for(const [id,binding] of Object.entries(p.content.bootstrap.workPackages||{}))if(binding.kind==='foundation'&&!binding.invalidatedAt){
   const wp=await call('GET','/api/v3/work_packages/'+id),status=await call('GET',wp._links.status.href);
   if(status.isClosed!==true)throw Error('Foundation work is incomplete: '+id);
  }
  const ready=await milestone(db,p,call),statuses=await require('../planning-v2/publication.cjs').collection(call,'/api/v3/statuses');
  const closed=statuses.filter(s=>s.isClosed===true&&/^(closed|done|finished)$/i.test(s.name));
  if(closed.length!==1)throw Error('Configure one supported Foundation completion status');
  if(ready._links.status.href!=='/api/v3/statuses/'+closed[0].id){
   await call('PATCH','/api/v3/work_packages/'+ready.id,{lockVersion:ready.lockVersion,_links:{status:{href:'/api/v3/statuses/'+closed[0].id}}});
   const check=await call('GET','/api/v3/work_packages/'+ready.id);if(check._links.status.href!=='/api/v3/statuses/'+closed[0].id)throw Error('Milestone completion did not verify');
  }
  p.content.bootstrap.ready={manifestId:manifest.id,foundationHash:foundationHash(manifest.content),evidence,override:override?{...override,actor}:null,milestoneId:ready.id,at:new Date().toISOString()};
  await save(db,p,actor,'Completed Foundation Ready',{manifestId:manifest.id,failedChecks:failed.map(c=>c.id),override:override||null});
  await db.query("UPDATE pm_planning.bootstrap_runs SET lifecycle='active' WHERE id=$1",[p.content.bootstrap.runId]);return p.content.bootstrap.ready;
 });}finally{db.release();}
}
module.exports={inspectMilestone,milestone,recordPublished,admission,complete,foundationHash};
