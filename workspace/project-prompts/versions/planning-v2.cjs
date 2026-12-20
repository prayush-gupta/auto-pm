'use strict';
const {hash,checkInstructions}=require('../catalog.cjs');
const {validateSchema}=require('./grooming-v1.cjs');
const work=require('../../planning-v2/work-first-contracts.cjs');
const schemas=require('../../planning-v2/contracts.cjs').schemas;
const names={epics:'epic',stories:'story',merge:'merge',consolidate:'consolidation'};
const short=key=>key.slice(5);
function contextFor(key,context){
 const k=short(key),name=names[k]||k;
 if(!context||!Array.isArray(context.sources)||!context.input)throw Object.assign(Error('Authorized planning inputs and source provenance are required.'),{code:'PROMPT_CONTEXT_INVALID',status:400});
 validateSchema(schemas[name+'Input'],context.input);
 const seen=new Set();for(const source of context.sources){if(typeof source.id!=='string'||typeof source.hash!=='string'||seen.has(source.id))throw Error('Invalid planning source provenance');seen.add(source.id);}
 return {input:context.input,...(context.sharedGuidance?{sharedGuidance:context.sharedGuidance}:{}),sources:context.sources.map(s=>({id:s.id,hash:s.hash,revision:s.revision})),...(context.feedback?{feedback:context.feedback}:{}),...(context.phase?{phase:context.phase}:{})};
}
function schemaFor(key,context){const k=short(key);return work.outputSchema(k,context.input,schemas);}
function assemble({key,instructions,context,model,correction,entry}){
 checkInstructions(instructions,entry);const data=contextFor(key,context),schema=schemaFor(key,data);
 let messages=[{role:'system',content:entry.rules+'\nThe following JSON contract is mandatory: '+JSON.stringify(schema)},
 {role:'user',content:JSON.stringify({editable_instructions:instructions,authorized_context:data,...(correction?{validation_errors:String(correction).slice(0,2000)}:{})})}];
 messages=require('../../research-prompt.cjs').request({messages},entry.role).messages;
 const {estimatedInputTokens:estimatedTokens,estimation}=require('../../profile-capacity.cjs').inputBudget(model?.capacity,{messages});
 if(estimatedTokens+model.outputTokens+512>model.contextTokens)throw Object.assign(Error('Complete planning request exceeds the context budget. Reduce the source batch; required input was not removed.'),{code:'PROMPT_CONTEXT_LIMIT',status:413});
 return {messages,estimatedTokens,budgetMeasurement:{method:estimation,measuredTokens:false},contextHash:hash(data),provenance:{sources:data.sources}};
}
function validateOutput(key,output,context,_schema){
 const data=contextFor(key,context),input=data.input,k=short(key);validateSchema(schemaFor(key,data),output);
 const known=rows=>new Map(rows.map(w=>[w.id,w]));
 if(k==='workDedup'){
  const ids=known(input.work);for(const group of output.groups)if(new Set(group.memberIds).size<2||group.memberIds.some(id=>!ids.has(id)))throw Error('Merge references unknown work or fewer than two distinct work items');
 }else if(k==='masterStories'){
  const ids=known(input.work),seen=new Set();for(const story of output.stories){if(!story.workIds.length||story.workIds.some(id=>!ids.has(id)))throw Error('Story references unknown work');if(new Set(story.workIds.map(id=>ids.get(id).foundation)).size>1)throw Error('Keep Foundation and feature responsibilities separate');story.workIds.forEach(id=>seen.add(id));}
  if(seen.size!==ids.size)throw Error('Every approved work item must remain covered');
  require('../../planning-v2/work-first.cjs').draftStories(input.work.map(w=>({...w,originIds:[w.id]})),output,'validation');
 }else if(k==='sliceDrafts'){
  require('../../planning-v2/work-first-v4.cjs').draftStories(input.work.map(w=>({...w,responsibilities:w.obligations.map(o=>o.responsibility),originIds:[w.id]})),output,'validation');
 }else if(k==='sliceCoverage'){
  require('../../planning-v2/work-first-v4.cjs').validateCoverage(input,output);
 }else if(k==='sliceStories'){
  require('../../planning-v2/work-first-v3.cjs').draftStories(input.work.map(w=>({...w,responsibilities:w.obligations.map(o=>o.responsibility),originIds:[w.id]})),output,'validation');
 }else if(k==='sliceQuality'){
  require('../../planning-v2/work-first-v3.cjs').qualityFindings(input,output);
 }else if(k==='storyDependencies'){
  const all=[...known([...input.producers,...input.consumers]).values()];
  if(output.links.some(l=>!input.producers.some(p=>p.id===l.producer)||!input.consumers.some(c=>c.id===l.consumer)||input.forbiddenLinks.some(f=>f.producer===l.producer&&f.consumer===l.consumer)))throw Error('Dependency is outside the supplied scope or reverses an existing prerequisite');
  require('../../planning-v2/work-first.cjs').topological(all,output.links);
 }else if(k==='storyCategories')require('../../planning-v2/work-first.cjs').partition(input.stories,output.groups,'storyIds');
 else if(k==='consolidate')require('../../planning-v2/consolidation.cjs').combine(input.epics,output);
 else{
  const ids=new Set(),visit=value=>{if(Array.isArray(value))value.forEach(visit);else if(value&&typeof value==='object'){if(typeof value.sectionId==='string')ids.add(value.sectionId);Object.values(value).forEach(visit);}};visit(input);
  const check=value=>{if(Array.isArray(value))value.forEach(check);else if(value&&typeof value==='object'){if(value.sectionId&&!ids.has(value.sectionId))throw Error('Output references an unauthorized source section');Object.values(value).forEach(check);}};check(output);
  if(k==='merge'){
   const previous=input.proposals.flatMap(p=>[...p.uncertainty,...p.epics.flatMap(e=>e.uncertainty)]),retained=[...output.uncertainty,...output.epics.flatMap(e=>e.uncertainty)];
   if(previous.some(p=>!retained.some(r=>r.issue===p.issue)))throw Error('Merge omitted an unresolved question');
  }
 }
 return output;
}
async function inferValidated({key,instructions,context,model,infer,checkAccess,entry}){
 const executorRepairs=['sliceStories','sliceQuality','sliceDrafts','sliceCoverage'].includes(short(key));
 let error;for(let attempt=0;attempt<(executorRepairs||model.provider==='openai_compatible'?1:3);attempt++){
  await checkAccess();const request=assemble({key,instructions,context,model,entry,correction:error?.message}),schema=schemaFor(key,context);
  const result=await infer({...request,attempt,schema,model});await checkAccess();
  try{if(result.done_reason==='length')throw Error('Planning output was truncated');const output=result.message?JSON.parse(result.message.content):result;return {output:validateOutput(key,output,context,schema),request,result};}catch(e){if(executorRepairs)throw Object.assign(Error('Planning candidate failed validation: '+e.message),{code:'PLANNING_CONTENT_INVALID',validationErrors:e.validationErrors});if(model.provider==='openai_compatible')throw Object.assign(Error('Provider output failed validation: '+e.message),{code:'CLOSED_OUTPUT_INVALID',noRetry:true,providerError:true});error=e;}
 }
 throw Object.assign(Error('Planning output failed validation after two repairs. Nothing was published.'),{status:422,code:'PROMPT_OUTPUT_INVALID',cause:error});
}
module.exports={contextFor,schemaFor,assemble,validateOutput,inferValidated};
