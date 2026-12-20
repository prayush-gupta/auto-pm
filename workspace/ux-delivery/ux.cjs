'use strict';
const workstreams=Object.freeze(['frontend','backend','data','infrastructure','integration','design','quality','security']);
const defaultReasons=Object.freeze({skipped:'Approved UX and supplied references provide the design basis.',not_applicable:'This scope does not need a preliminary prototype.',ux_not_applicable:'This scope has no interactive user experience.'});
function text(value,label,required=false){
  if(value===undefined&&!required)return '';
  if(typeof value!=='string'||value.length>8000||(required&&!value.trim()))throw Error('Provide '+label+'.');
  return value.trim();
}
// A pure adapter; caller persists using the existing project save/audit mechanism.
// Deliberately excludes approval and story authority from browser decision updates.
function updateDecisions(previous={},patch={}){
  // Only the decision patch is editable. Preserve coordinator-owned retained
  // bundles/evidence when a prototype or UX decision changes.
  const next={...previous,...normalizeMetadata(previous)};
  if(patch.ux){
    const {applicability}=patch.ux;
    if(!['required','not_applicable'].includes(applicability))throw Error('Choose UX applicability.');
    next.ux={applicability,reason:text(patch.ux.reason??(applicability==='not_applicable'?defaultReasons.ux_not_applicable:''),'a UX reason',applicability==='not_applicable')};
    if(applicability==='required'&&patch.ux.platforms!==undefined){
      const platforms=patch.ux.platforms;
      if(!Array.isArray(platforms)||platforms.some(p=>!['desktop','tablet','mobile'].includes(p)))throw Error('Choose valid platforms.');
      next.ux.platforms=[...new Set(platforms)];
      next.ux.designSystem=text(patch.ux.designSystem,'the design system');
    }
    if(previous.ux?.approvedRevision!==undefined)next.ux.approvedRevision=previous.ux.approvedRevision;
  }
  if(patch.prototype){
    const {decision}=patch.prototype;
    if(!['required','skipped','not_applicable'].includes(decision))throw Error('Choose a prototype decision.');
    next.prototype={decision,reason:text(patch.prototype.reason??defaultReasons[decision]??'','a prototype reason',decision!=='required')};
    if(decision==='skipped')next.prototype.designBasis=text(patch.prototype.designBasis,'the alternative design basis',true);
  }
  return next;
}
function normalizeMetadata(value={}){
  if(value.version!==undefined&&value.version!==1)throw Error('Unsupported UX delivery version.');
  return {version:1,ux:{...(value.ux??{})},prototype:{...(value.prototype??{})},stories:structuredClone(value.stories??{})};
}
function assertUxDecision(run){
  const ux=run.uxDelivery?.ux;
  if(!['required','not_applicable'].includes(ux?.applicability))throw Error('Choose required or not applicable for UX before continuing.');
  if(ux.applicability==='not_applicable')text(ux.reason,'a UX not-applicable reason',true);
}
function dependsOnUx(run,key){
  return run.stageVersion===2&&run.uxDelivery?.ux?.applicability==='required'&&
    (run.uxDependentArtifacts?.includes(key)??(key==='technical/hld'||Boolean(run.uxVisualVersions?.[run.approved?.['ux/package']]&&
      (['technical/api-catalog','technical/data-model','pm/work-breakdown.json'].includes(key)||key.startsWith('technical/lld/')))));
}
function approvedUx(run){
  const revision=run.approved?.['ux/package'];
  const artifact=run.artifacts?.['ux/package']?.[revision-1];
  return artifact?{reference:'ux/package',revision,body:artifact.body,data:artifact.data}:null;
}
function technicalBlocker(run,key){
  if(!dependsOnUx(run,key))return null;
  if(run.stale?.['ux/package'])return {code:'REFERENCE_STALE',reason:'Review the changed UX package.',reference:'ux/package'};
  if(!approvedUx(run))return {code:'UX_REQUIRED',reason:'Approve the UX package before generating this dependent technical section.',reference:'ux/package'};
  return null;
}
// Explicit producer references only: categories alone never add or remove prerequisites.
function designPrerequisites({needsUx=false,needsPrototype=false,prototypeIsOutput=false,uxRevision,prototypeReference,prototypeRevision}={}){
  const result=[];
  if(needsUx)result.push({reference:'ux/package',gate:'grooming',...(uxRevision!==undefined?{revision:uxRevision}:{}),reason:'Use the approved UX package.'});
  if(needsPrototype&&!prototypeIsOutput){
    if(!prototypeReference)throw Error('Provide the required preliminary prototype reference.');
    result.push({reference:prototypeReference,gate:'coding',...(prototypeRevision!==undefined?{revision:prototypeRevision}:{}),reason:'Use the required preliminary prototype.'});
  }
  return result;
}
function prototypeStatus(metadata,{needsPrototype=false,prototypeIsOutput=false}={}){
  const p=metadata?.prototype??{};
  if(!needsPrototype||prototypeIsOutput)return {decision:p.decision??'undecided',required:false};
  if(!p.decision)return {decision:'undecided',required:true,blocker:{code:'PROTOTYPE_REQUIRED',reason:'Choose whether this work needs a preliminary prototype.'}};
  if(p.decision==='skipped'&&!p.designBasis?.trim())return {decision:p.decision,required:true,blocker:{code:'REFERENCE_MISSING',reason:'Record the alternative design basis.'}};
  return {decision:p.decision,required:p.decision==='required'};
}
module.exports={workstreams,defaultReasons,normalizeMetadata,updateDecisions,assertUxDecision,dependsOnUx,approvedUx,technicalBlocker,designPrerequisites,prototypeStatus};
