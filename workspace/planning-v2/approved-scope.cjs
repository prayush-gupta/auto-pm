'use strict';
const {hash}=require('../planning-modes.cjs');
const {stableId}=require('../bootstrap/publication.cjs');
const base=require('./work-first.cjs');
const sorted=xs=>[...(xs||[])].sort();
const signature=x=>hash([!!x.foundation,sorted(x.planningItemIds),sorted(x.requirementIds),
 sorted(x.decisionIds),sorted(x.approvedDecisions?.map(hash))]);

// Match the complete approved obligation set, never just a title or a model ID.
function prepare(prior,work,namespace,brief){
 const stories=prior?.masterStories||[],matched=new Map(),restored=new Map();
 const topics=[],links=[],findings=[];
 const candidates=work.map(w=>({w,key:signature(w),obligations:brief(w).obligations}));
 for(const s of stories){
  const key=signature(s),group=candidates.filter(c=>c.key===key);
  const previous=(prior.obligationInventory||[]).filter(o=>s.workIds?.includes(o.workId));
  const old=previous.map(o=>o.responsibility),fresh=group.flatMap(c=>c.obligations.map(o=>o.responsibility));
  if(!s.planningItemIds?.length||group.length!==1||!old.length||!s.deliverySlices?.length||
     stories.filter(t=>signature(t)===key).length!==1||new Set(old).size!==old.length||
     hash(sorted(old))!==hash(sorted(fresh)))continue;
  const {w,obligations}=group[0],id=stableId(namespace+':retained:'+s.id);
  const mapping=new Map(previous.map(o=>[o.id,obligations.find(v=>v.responsibility===o.responsibility).id]));
  const deliverySlices=s.deliverySlices.map((d,i)=>({id:stableId(id+':slice:'+i),description:d.description,
   obligationIds:d.obligationIds.map(k=>mapping.get(k))}));
  if(deliverySlices.some(d=>!d.obligationIds.length||d.obligationIds.some(k=>!k)))continue;
  const current={...base.merge([w],{groups:[{memberIds:[w.id]}]},namespace)[0],id,originIds:[id],workIds:[w.id],
   title:s.title,outcome:s.outcome,scope:s.scope,responsibilities:s.responsibilities,exclusions:s.exclusions,
   groomingQuestions:s.groomingQuestions,verificationCondition:s.verificationCondition,deliverySlices,
   obligationCoverage:deliverySlices.flatMap(d=>d.obligationIds.map(obligationId=>({obligationId,workId:w.id,deliverySliceId:d.id})))};
  restored.set(w.id,current);matched.set(s.id,id);
 }
 for(const e of prior?.epics||[]){
  const storyIds=e.storyIds.map(id=>matched.get(id)).filter(Boolean);
  if(e.kind==='feature'&&storyIds.length)topics.push({id:stableId(namespace+':retained-topic:'+e.id),title:e.title,purpose:e.purpose,storyIds});
 }
 for(const l of prior?.dependencyLinks||[]){
  const producer=matched.get(l.producer),consumer=matched.get(l.consumer);
  if(producer&&consumer)links.push({producer,consumer,reason:'Previously approved prerequisite',origin:'inherited'});
 }
 for(const story of stories)if(!matched.has(story.id))findings.push({kind:'approved_scope_changed',storyIds:[],sliceIds:[],obligationIds:[],
  reason:'Review changed or unmatched approved scope before replacing '+story.title+' — '+(story.verificationCondition||story.outcome)});
 return {restored,topics,links,findings};
}
// Explicit change requests can replace text. Surface every departure from
// the approved baseline through the existing quality acknowledgement gate.
function reviewChanges(prior,output){
 if(!prior?.masterStories||!output.masterStories)return;
 const describe=(s,o)=>hash([signature(s),s.title,s.outcome,s.scope,s.exclusions,s.verificationCondition,
  s.groomingQuestions,s.deliverySlices?.map(d=>d.description),o.epics.find(e=>e.id===s.parentId)?.title,
  sorted(s.dependencies?.map(id=>o.masterStories.find(t=>t.id===id)).filter(Boolean).map(signature))]);
 const findings=[];
 for(const before of prior.masterStories){
  if(output.masterStories.some(after=>describe(after,output)===describe(before,prior)))continue;
  const affected=output.masterStories.filter(s=>s.planningItemIds?.some(id=>before.planningItemIds?.includes(id)));
  findings.push({kind:'approved_scope_changed',storyIds:affected.map(s=>s.id),sliceIds:[],obligationIds:[],
   reason:'Compare the revised scope and prerequisites with the previous approval for '+before.title+' — '+(before.verificationCondition||before.outcome)});
 }
 if(findings.length){
  const quality=output.qualityReview??={findings:[]};
  quality.findings.push(...findings);quality.status='needs_human_review';quality.requiresAcknowledgement=true;
 }
}
module.exports={prepare,reviewChanges};
