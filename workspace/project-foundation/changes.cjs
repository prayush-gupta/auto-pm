'use strict';
const {digest,check,establish}=require('./revision.cjs');
const {fromManifest}=require('./impact.cjs');
const {validateManifest}=require('../bootstrap/contracts.cjs');
const {ownership}=require('./authority.cjs');

// Only executable checks and their exact references travel to a Project worker.
function suite(manifest,keys){
 const requirements=manifest.foundationRequirements.filter(r=>keys.includes(r.componentId)&&r.discovery!=='not_applicable');
 const acceptanceCriteria=manifest.acceptanceCriteria.filter(c=>c.required&&requirements.some(r=>r.id===c.requirementId));
 check(acceptanceCriteria.length&&requirements.filter(r=>r.mandatory).every(r=>acceptanceCriteria.some(c=>c.requirementId===r.id)),
  'Reviewed executable acceptance criteria are required');
 const select=(dict,ref)=>Object.fromEntries(acceptanceCriteria.filter(c=>c[ref]).map(c=>[c[ref],dict[c[ref]]]));
 return {acceptanceCriteria,files:select(manifest.files,'file_ref'),commands:select(manifest.commands,'command_ref'),
  targets:select(manifest.targets,'target_ref')};
}

async function change(ctx,body){
 const {id,state,grant,save,actor,db}=ctx;
 check(!state.discovery,'Resolve discovery first');
 if(body.action==='proposeChange'){
  grant('plans.edit');
  validateManifest(body.manifest,id);
  const generation=await ownership(db,id,body.repositoryId);
  const project={id,content:{settings:{repositoryId:body.repositoryId}},projectFoundation:{...state,projectId:id}};
  const review=fromManifest(project,body.manifest);
  check(!review.command.items.some(i=>i.kind==='conflict'),'Resolve architecture conflicts');
  const changes=review.command.items.filter(i=>!['feature-specific','reuse'].includes(i.kind));
  check(changes.length,'No material Project change');
  const shared=new Set([...state.components,...changes].map(i=>i.key));
  for(const item of changes){
   check(item.dependencies.every(k=>shared.has(k)),'Resolve non-Project dependencies first');
   suite(body.manifest,[item.key]);
  }
  const draft={projectId:id,base:state.head,author:actor,review,changes,manifest:body.manifest,generation,repositoryId:body.repositoryId};
  state.projectDraft={...draft,digest:digest(draft),resource:await require('./authority.cjs').reviewScope(db,ctx.row,actor,digest(draft))};
  return save('project-proposal',{proposal:state.projectDraft});
 }
 const draft=state.projectDraft;
 check(draft&&draft.digest===body.digest&&draft.base===state.head&&draft.projectId===id,'Stale Project proposal');
 const decision=grant('approval.decide',draft.resource);
 check(actor!==draft.author,'A separate Project approver must review this proposal');
 delete state.projectDraft;
 if(body.action==='rejectChange')return save('project-rejected',{digest:body.digest,decision});
 check(draft.generation===await ownership(db,id,draft.repositoryId),'Repository changed during review');
 const approval={...decision,key:body.digest,at:new Date().toISOString(),manifestHash:digest(draft.manifest)};
 const revision=establish(state,{id},{changes:draft.changes,summary:draft.review.command.summary,
  approval,evidence:draft.review.command.items});
 for(const work of state.work.filter(w=>w.revision===revision.number)){
  work.suite=suite(draft.manifest,[work.key]);
  work.architecture=approval.key;
 }
 return save('project-approved',{revision,approval,digest:body.digest});
}

// Recover the original signed architecture, including already-persisted 068
// work, without granting a worker Feature access or copying a Feature session.
async function featureSuite(db,id,plan,keys){
 const {rows:[row]}=await db.query(`SELECT content->'bootstrap'->'approvedArtifacts'->'stack-manifest' AS manifest,
 content->'approvals'->$3::text AS approval FROM pm_workspace.features
 WHERE parent_project_id=$1 AND id=$2 AND content->'archived' IS DISTINCT FROM 'true'::jsonb`,
 [id,plan.featureId,plan.approvalId]);
 check(row?.approval?.status==='approved'&&row.approval.gate==='bootstrap:architecture'&&
  row.approval.artifacts.includes(plan.manifestId)&&row.approval.artifacts.includes(plan.reviewId)&&
  row.manifest?.id===plan.manifestId&&row.manifest.content.projectId===plan.featureId&&
  digest(row.manifest.content)===row.manifest.hash,'Refresh the affected Feature architecture approval');
 return suite(row.manifest.content,keys);
}
async function checks(db,id,state,work){
 const latest=new Map(state.plans.map(p=>[p.featureId,p]));
 const {rows:[entry]}=await db.query(`SELECT event->'revision' AS revision FROM pm_workspace.foundation_events
  WHERE project_id=$1 AND event->'revision'->>'number'=$2`,[id,String(work.revision)]);
 const approved=entry?.revision;
 const change=approved?.diff?.find(d=>d.after?.key===work.key)?.change;
 check(change&&approved.approval?.actor&&approved.approval.at&&
  change.implementation===work.implementation&&change.tests===work.tests&&
  digest(change.repositories)===digest(work.repositories)&&digest(change.dependencies)===digest(work.dependencies),
  'Recover the exact approved Project change');
 const source=state.plans.find(p=>p.revision===work.revision&&p.featureId===approved.origin&&
  p.keys.includes(work.key)&&p.approvalId===approved.approval.key);
 if(work.suite)check(!approved.origin&&work.architecture===approved.approval.key&&
  digest(work.suite.acceptanceCriteria)===digest(JSON.parse(change.tests).filter(c=>c.required)),'Project approval changed');
 check(work.suite||source,'Reconcile the approved architecture before dispatch');
 const primary=work.suite||await featureSuite(db,id,source,[work.key]);
 const regression=[];
 for(const featureId of new Set([...(change.affected||[]),...(work.affected||[]),
  ...state.plans.filter(p=>p.revision<work.revision&&p.keys.includes(work.key)).map(p=>p.featureId)])){
  const plan=latest.get(featureId);
  if(!plan?.keys.includes(work.key)||plan.revision>=work.revision)continue;
  check(plan.projectId===id&&plan.approvalId,'Reconcile affected Feature ownership');
  regression.push({featureId,manifestId:plan.manifestId,digest:plan.digest,
   suite:await featureSuite(db,id,plan,[work.key])});
 }
 return {primary,regression};
}
module.exports={change,checks};
