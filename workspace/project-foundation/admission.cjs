'use strict';
const {digest,check}=require('./revision.cjs');
const {prerequisites}=require('./integration.cjs');
function pin(feature,componentIds){
 const review=feature.content.bootstrap?.approvedArtifacts?.['foundation-impact']?.content;
 if(!review)return null;
 check(review.command.featureId===feature.id,'Impact belongs to a different Feature');
 const componentMap=new Map(feature.content.bootstrap.approvedArtifacts['stack-manifest'].content.components.map(c=>[c.id,c]));
 const active=new Set(componentIds);
 for(const id of active)for(const dep of componentMap.get(id)?.dependsOn||[])active.add(dep);
 const unknown=!active.size||[...active].some(id=>!componentMap.has(id));
 const keys=review.command.items.filter(i=>i.kind!=='feature-specific'&&
  (unknown||!i.componentIds?.length||i.componentIds.some(id=>active.has(id)))).map(i=>i.key);
 return {digest:review.digest,keys};
}
async function verify(row,feature,binding,options,adapters){
 const expected=pin(feature,binding.componentIds||[]);
 check(expected&&digest(expected)===digest(binding.projectFoundation),'Reconcile published Project dependencies');
 const plan=row.state.plans.find(p=>p.digest===expected.digest&&p.featureId===feature.id);
 check(plan&&plan.projectId===feature.parent_project_id&&!row.archived_at&&!row.state.migrationPending,'Project plan unavailable');
 const revisions=[];
 const ready=await prerequisites(row.state,plan.digest,expected.keys,async(component,work)=>{
  const proof=work?.evidence;
  check(proof&&proof.repositoryId===options.repositoryId&&proof.base===options.base&&proof.branch===options.baseBranch&&
    proof.accepted===true&&proof.qa?.verified===true&&proof.gate2?.status==='approved'&&
    proof.gate2.head_sha===proof.integration_sha&&String(proof.gate2.wp)===String(work.publication?.trackerId)&&
    work.publication?.bindingRevision===row.binding_revision&&work.destination===Number(row.tracker_project_id)&&
    Number.isFinite(proof.validUntil)&&proof.validUntil>Date.now(),'Reverify Project Foundation implementation, QA and delivery binding');
  check(await adapters.owned(plan.projectId,proof.repositoryId),'Repository ownership changed');
  const live=await adapters.verify(work,proof);
  check(live?.evidenceRevision===proof.evidenceRevision,'Reconcile changed implementation evidence');
  revisions.push(live.evidenceRevision);
  return live;
 });
 check(ready,'Project Foundation implementation pending verification');
 return {status:'ready',projectId:plan.projectId,revision:plan.revision,evidenceRevision:digest({expected,revisions})};
}
module.exports={pin,verify};
