'use strict';
// Additional deny-only check. It never issues a grant, changes a hold, creates
// an approval or calls a tracker or runner from an admission transaction.
const {check,digest}=require('./revision.cjs');
function dependencies(state,featureId,manifest,binding){
 const plan=state.plans.find(p=>p.featureId===featureId&&p.manifestId===manifest.id);
 check(plan&&!state.migrationPending,'Finish or retry the approved architecture projection in Project Foundation.');
 check(!plan.reassess,'Review the Foundation changes affecting this Feature before dispatch.');
 check(binding.manifestId===manifest.id,'Reconcile the work package with the current architecture.');
 check(Array.isArray(plan.dependencies)&&plan.keys.every(k=>plan.dependencies.some(d=>d.key===k&&d.componentIds?.length)),
  'Reassess missing component dependencies.');
 const graph=new Map(manifest.content.components.map(c=>[c.id,c.dependsOn]));
 const ids=new Set(binding.componentIds||[]);
 for(const id of ids)for(const dependency of graph.get(id)||[])ids.add(dependency);
 const all=!ids.size||[...ids].some(id=>!graph.has(id));
 return plan.dependencies.filter(d=>all||d.componentIds.some(id=>ids.has(id))).map(d=>{
  const component=state.components.find(c=>c.key===d.key);
  check(component&&component.revision<=Math.max(plan.revision,plan.validatedRevision||0),'Reassess changed Foundation capability '+d.key);
  const work=state.work.find(w=>w.key===d.key&&w.revision===component.revision);
  // Adopted capabilities have no new implementation work. They remain
  // subject to all existing architecture and repository readiness gates.
  if(!work)check(component.adopted===true,'Missing implementation record for '+d.key);
  return work;
 }).filter(Boolean);
}
function assertVerified(row,work,scope,now=Date.now()){
 const proof=work.evidence,receipt=work.publication;
 const reason='Verify Project Foundation '+work.key+' (v'+work.revision+') before starting this story.';
 check(work.projectId===scope.parentId&&work.status==='verified'&&proof?.status==='ready'&&
  proof.projectId===scope.parentId&&proof.workId===work.id&&!proof.invalidated&&
  receipt?.trackerId&&receipt.bindingRevision===row.binding_revision&&
  receipt.destination===Number(row.tracker_project_id)&&proof.repositoryId===scope.repositoryId&&
  proof.branch===scope.branch&&proof.base===scope.base&&proof.evidenceRevision&&
  Number.isFinite(proof.validUntil)&&proof.validUntil>now&&proof.accepted===true&&
  proof.qa?.verified===true&&proof.gate2?.status==='approved'&&proof.gate2.gate==='gate2'&&
  String(proof.gate2.wp)===String(receipt.trackerId)&&proof.gate2.head_sha===proof.integration_sha&&
  /^[0-9a-f]{40}([0-9a-f]{24})?$/.test(proof.integration_sha||''),reason);
}
async function checkStory(control,parentId,feature,manifest,binding,options){
 const row=await require('./service.cjs').read(control,parentId);
 check(!row.archived_at,'Project archived');
 const settings=feature.content.settings||{};
 const scope={parentId,repositoryId:options.repositoryId||settings.repositoryId,
  branch:options.baseBranch||settings.baseBranch||'main',base:options.base||settings.baseSha};
 const plan=row.state.plans.find(p=>p.featureId===feature.id&&p.manifestId===manifest.id);
 check(plan?.projectId===parentId&&plan.reviewId===feature.content.bootstrap.approvedArtifacts['foundation-documentation'].id,
  'Review the Project Foundation projection for this architecture.');
 const required=dependencies(row.state,feature.id,manifest,binding);
 for(const work of required){
  assertVerified(row,work,scope);
  const owned=await control.query('SELECT 1 FROM pm_workspace.project_repositories WHERE project=$1 AND repository_id=$2',[parentId,scope.repositoryId]);
  check(owned.rowCount===1,'Reconnect the approved Project repository and revalidate.');
 }
 if(!required.length)return;
 const pin=digest({parentId,manifest:manifest.id,plan:plan.digest,evidence:required.map(w=>w.evidence.evidenceRevision)});
 if(options.gate1)check(feature.content.approvals?.[options.gate1]?.projectFoundationProof===pin,
  'Foundation evidence changed. Review a new Gate 1 approval.');
 return pin;
}
module.exports={dependencies,assertVerified,checkStory};
