'use strict';
const {createHash}=require('node:crypto');
function canonical(x){
 if(Array.isArray(x))return x.map(canonical);
 if(x&&typeof x==='object')return Object.fromEntries(Object.keys(x).sort().filter(k=>x[k]!==undefined).map(k=>[k,canonical(x[k])]));
 return x;
}
const digest=x=>createHash('sha256').update(JSON.stringify(canonical(x))).digest('hex');
function check(ok,message){if(!ok)throw Error(message);}
function establish(state,ctx,{origin=null,changes,summary,approval,evidence,existing=false}){
 const previous=state.head,number=previous+1;
 check(changes.length && approval.actor && approval.at,'Missing approval or changes');
 const diff=changes.map(change=>{
  const before=state.components.find(c=>c.key===change.key)||null;
  const after={key:change.key,description:change.description,decision:change.reason,revision:number,
   ...(existing?{adopted:true}:{}),
   ...(change.technology?{technology:change.technology,version:change.version,requirements:change.requirements,decisions:change.decisions}:{})};
  state.components=state.components.filter(c=>c.key!==change.key).concat(after);
  if(!existing)state.work.push({id:[ctx.id,number,change.key].join('/'),projectId:ctx.id,revision:number,
   key:change.key,implementation:change.implementation,tests:change.tests,repositories:change.repositories,
   affected:[...new Set(change.affected||[])],dependencies:change.dependencies,status:'pending',destination:null});
  return {before,after,change};
 });
 state.head=number;
 for(const draft of state.drafts)draft.stale=true;
 for(const plan of state.plans)if(changes.some(c=>plan.keys.includes(c.key)||c.affected?.includes(plan.featureId)))
  plan.reassess=true;
 const components=structuredClone(state.components);
 const documentation=['# Project Foundation v'+number,summary,...components.map(c=>
  '## '+c.key+'\n'+c.description+'\n\nDecision — '+c.decision)].join('\n\n');
 state.documentation=documentation;
 return {number,previous,origin,summary,approval,evidence,diff,components,documentation,
  implementation:existing?'existing-unverified':'pending'};
}
function architectureApproval(feature,proposal,key){
 const approval=feature.content.approvals?.[key];
 const manifest=feature.content.bootstrap?.approvedArtifacts?.['stack-manifest'];
 const review=feature.content.bootstrap?.approvedArtifacts?.['foundation-impact'];
 check(approval?.status==='approved'&&approval.gate==='bootstrap:architecture'&&
  approval.artifacts.includes(manifest?.id)&&approval.artifacts.includes(review?.id)&&
  manifest.hash===proposal.manifestHash&&review.content.digest===proposal.digest,
  'Exact architecture and impact approval required');
 return {key,actor:approval.actor,at:approval.at,manifestId:manifest.id,reviewId:review.id};
}
module.exports={digest,check,establish,architectureApproval};
