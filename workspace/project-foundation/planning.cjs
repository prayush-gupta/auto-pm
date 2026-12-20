'use strict';
const {check}=require('./revision.cjs');

// The model inventory has already passed coverage and cycle validation.
// Preserve prerequisite components when replacing duplicate local plan edges.
function scopePlan(project,manifest,plan){
 const docs=project.content?.bootstrap?.approvedArtifacts?.['foundation-documentation'];
 if(!docs?.content?.pages?.['Foundation Impact'])return plan;
 const baseline=project.projectFoundation;
 const approved=baseline?.plans.find(p=>p.featureId===project.id&&p.manifestId===manifest.id&&p.reviewId===docs.id);
 check(approved&&!approved.reassess&&baseline.projectId===project.parent_project_id,
  'Reconcile Project Foundation approval before development planning.');
 // An adopted component alone has no Project implementation receipt.
 // Pending internal work alone does not establish a tracker task.
 const owned=new Set(approved.keys.filter(key=>!baseline.components.find(c=>c.key===key)?.adopted));
 const requirements=new Map(manifest.content.foundationRequirements.map(r=>[r.id,r.componentId]));
 const removed=new Map();
 for(const task of plan.foundation){
  const keys=task.requirementIds.map(id=>requirements.get(id));
  if(!keys.some(key=>owned.has(key)))continue;
  check(keys.every(key=>owned.has(key)),'Separate Project and Feature requirements before planning.');
  let covered=true;
  for(const key of keys){
   const component=baseline.components.find(c=>c.key===key);
   const matches=component&&baseline.work.filter(w=>w.key===key&&w.revision===component.revision);
   check(matches?.length,'Missing Project Foundation work for '+key);
   check(!matches.some(w=>w.unresolved),'Reconcile Project Foundation publication for '+key);
   if(!matches.every(w=>w.published===true))covered=false;
  }
  if(covered)removed.set(task.id,[...keys,...task.componentIds]);
 }
 if(!removed.size)return plan;
 const inventory=new Map(plan.foundation.map(t=>[t.id,t]));
 function link(task){
  const componentIds=new Set(task.componentIds),dependsOn=new Set(),visited=new Set();
  function visit(id){
   if(visited.has(id))return;
   visited.add(id);
   if(!removed.has(id)){dependsOn.add(id);return;}
   for(const key of removed.get(id))componentIds.add(key);
   inventory.get(id).dependsOn.forEach(visit);
  }
  task.dependsOn.forEach(visit);
  return {...task,componentIds:[...componentIds],dependsOn:[...dependsOn]};
 }
 return {...plan,foundation:plan.foundation.filter(t=>!removed.has(t.id)).map(link),features:plan.features.map(link)};
}
module.exports={scopePlan};
