'use strict';
const ux=require('./ux.cjs');
function evaluate(story={},resolve=()=>null){
 const result={grooming:{eligible:true,blockers:[]},coding:{eligible:true,blockers:[]}};
 const deps=story.prerequisites??[];
 if(!Array.isArray(deps)||deps.length>32)throw Error('Declare at most 32 prerequisites.');
 for(const dep of deps){
  if(!dep||!['grooming','coding'].includes(dep.gate)||typeof dep.reference!=='string'||!dep.reference.trim()||dep.reference.length>200||typeof dep.reason!=='string'||!dep.reason.trim())throw Error('Invalid design prerequisite.');
  const producer=resolve(dep.reference);
  let blocker;
  if(!producer?.approved)blocker={code:producer?.code??(dep.reference==='ux/package'?'UX_REQUIRED':'REFERENCE_MISSING'),reference:dep.reference,reason:dep.reason};
  else if(producer.stale||(dep.revision!==undefined&&String(dep.revision)!==String(producer.revision)))blocker={code:'REFERENCE_STALE',reference:dep.reference,reason:'Review changed prerequisite: '+dep.reference};
  if(blocker){result[dep.gate].blockers.push(blocker);if(dep.gate==='grooming')result.coding.blockers.push(blocker);}
 }
 for(const gate of Object.values(result))gate.eligible=gate.blockers.length===0;
 return result;
}
function storyMetadata(p,id){return p.content.uxDelivery?.stories?.[String(id)]??{};}
function validateStory(body){
 if(!/^[1-9]\d*$/.test(String(body.storyId))||!ux.workstreams.includes(body.primaryWorkstream))throw Error('Choose an existing story and primary workstream.');
 const next={primaryWorkstream:body.primaryWorkstream,prerequisites:body.prerequisites??[]};evaluate(next);return next;
}
function project(p,id){
 const metadata=storyMetadata(p,id),run=p.content.documentation;
 const result=evaluate(metadata,reference=>{
  if(reference==='ux/package'){const approved=ux.approvedUx(run??{});return approved&&{approved:true,revision:approved.revision,stale:!!run.stale?.[reference]};}
  if(reference==='prototype'){
   const policy=p.content.uxDelivery?.prototype;
   if(!policy?.decision)return {approved:false,code:'PROTOTYPE_REQUIRED'};
   if(policy.decision==='not_applicable'||policy.decision==='skipped'&&policy.designBasis?.trim())return {approved:true,revision:policy.decision};
   const selected=p.content.uxDelivery?.bundles?.[metadata.designReference?.bundleHash];return selected&&{approved:!!selected.approved,revision:selected.bundleHash};
  }
  const bundle=p.content.uxDelivery?.bundles?.[reference.replace(/^bundle:/,'')];
  return bundle&&{approved:!!bundle.approved,revision:bundle.bundleHash,stale:false};
 });
 const saved=metadata.designReference?.bundleHash;
 const packages=run?.uxExecutionVersions;
 const approved=packages?.[run?.approved?.['ux/package']];
 if(saved&&Object.values(packages??{}).some(pin=>pin.bundleHash===saved)&&
    (approved?.bundleHash!==saved||run.stale?.['ux/package'])){
  result.coding.eligible=false;
  result.coding.blockers.unshift({code:'REFERENCE_STALE',reason:'Select the current approved UX package for this story.'});
 }
 if(run?.stageVersion===2&&!ux.workstreams.includes(metadata.primaryWorkstream)){
  for(const gate of Object.values(result)){gate.eligible=false;gate.blockers.unshift({code:'WORKSTREAM_REQUIRED',reason:'Choose this story’s primary workstream and prerequisites.'});}
 }
 return result;
}
function assert(p,id,gate){const result=project(p,id)[gate];if(!result.eligible)throw Object.assign(Error(result.blockers.map(b=>b.reason).join('; ')),{code:result.blockers[0].code,status:409});return result;}
module.exports={evaluate,validateStory,storyMetadata,project,assert};
