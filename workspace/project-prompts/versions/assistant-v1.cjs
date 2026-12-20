'use strict';
const {hash,checkInstructions}=require('../catalog.cjs');
const {validateSchema}=require('./grooming-v1.cjs');
function contextFor(_key,context){
 if(!context?.project||typeof context.project.id!=='string'||!Array.isArray(context.messages)||!context.messages.length||!Array.isArray(context.sources))throw Object.assign(Error('Current project state, conversation and authorized source list are required.'),{status:400,code:'PROMPT_CONTEXT_INVALID'});
 if(context.messages.some(m=>!['user','assistant'].includes(m.role)||typeof m.content!=='string'))throw Error('Conversation contains an unsupported role');
 const seen=new Set();for(const s of context.sources){if(!/^S[1-9]\d*$/.test(s.id)||seen.has(s.id)||typeof s.hash!=='string'||typeof s.excerpt!=='string'||typeof s.url!=='string')throw Error('Invalid authorized answer source');seen.add(s.id);}
 return {project:context.project,messages:context.messages,sources:context.sources,evidenceStatus:context.evidenceStatus||'Current evidence supplied.'};
}
function schemaFor(_key,context){return {type:'object',additionalProperties:false,required:['answer','citations'],properties:{answer:{type:'string',minLength:1,maxLength:16000},citations:{type:'array',...(context.sources.length?{}:{maxItems:0}),items:{type:'string',...(context.sources.length?{enum:context.sources.map(s=>s.id)}:{})}}}};}
function assemble({key,instructions,context,model,entry,correction}){
 checkInstructions(instructions,entry);const data=contextFor(key,context),schema=schemaFor(key,data);
 let messages=[{role:'system',content:entry.rules+'\nMandatory JSON contract: '+JSON.stringify(schema)},{role:'user',content:JSON.stringify({editable_instructions:instructions,authorized_context:data,...(correction?{validation_errors:String(correction).slice(0,2000)}:{})})}];
 messages=require('../../research-prompt.cjs').request({messages},entry.role).messages;
 const {estimatedInputTokens:estimatedTokens}=require('../../profile-capacity.cjs').inputBudget(model?.capacity,{messages});if(estimatedTokens+model.outputTokens+512>model.contextTokens)throw Object.assign(Error('The complete question context exceeds the model budget. Reduce attachment or conversation scope; required context was not removed.'),{code:'PROMPT_CONTEXT_LIMIT',status:413});
 return {messages,estimatedTokens,contextHash:hash(data),provenance:{projectId:data.project.id,projectVersion:data.project.version,sources:data.sources.map(s=>({id:s.id,hash:s.hash,revision:s.revision}))}};
}
function validateOutput(key,output,context){
 const data=contextFor(key,context);validateSchema(schemaFor(key,data),output);
 for(const match of output.answer.matchAll(/\[(S\d+)\]/g))if(!data.sources.some(s=>s.id===match[1])||!output.citations.includes(match[1]))throw Error('Answer cites an unauthorized or undeclared source');
 const urls=new Set(data.sources.map(s=>s.url));
 for(const match of output.answer.matchAll(/https?:\/\/[^\s<>"()\]]+/g))if(!urls.has(match[0]))throw Error('Answer contains an unverified evidence URL');
 for(const match of output.answer.matchAll(/\]\(([^)]+)\)/g))if(!urls.has(match[1]))throw Error('Answer contains an unverified evidence link');
 return output;
}
async function inferValidated({key,instructions,context,model,infer,checkAccess,entry}){
 let error;for(let attempt=0;attempt<(model.provider==='openai_compatible'?1:3);attempt++){
  await checkAccess();const request=assemble({key,instructions,context,model,entry,correction:error?.message}),schema=schemaFor(key,context);
  const result=await infer({...request,attempt,schema,model});await checkAccess();
  try{if(result.done_reason==='length')throw Error('Answer was truncated');const output=result.message?JSON.parse(result.message.content):result;return {output:validateOutput(key,output,context),request,result};}catch(e){if(model.provider==='openai_compatible')throw Object.assign(Error('Provider output failed validation: '+e.message),{code:'CLOSED_OUTPUT_INVALID',noRetry:true,providerError:true});error=e;}
 }
 throw Object.assign(Error('Answer failed validation after two repairs. No answer was saved.'),{code:'PROMPT_OUTPUT_INVALID',status:422,cause:error});
}
module.exports={contextFor,schemaFor,assemble,validateOutput,inferValidated};
