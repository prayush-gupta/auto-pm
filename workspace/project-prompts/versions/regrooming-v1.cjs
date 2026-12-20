'use strict';
const {hash,checkInstructions}=require('../catalog.cjs');
const agent=require('../../regrooming.cjs');
function contextFor(_key,context,maxTokens){return agent.evidence(context.story,maxTokens);}
function schemaFor(){return agent.schema();}
function assemble({instructions,context,model,entry,protectedRules,correction}){
 checkInstructions(instructions,entry);
 const schema=schemaFor();
 const budget=model.contextTokens-model.outputTokens-require('../../profile-capacity.cjs').estimate({prompt:(protectedRules??entry.rules)+' '+instructions,format:schema},model.capacity)-2048;
 const data=contextFor(entry.key,context,budget);
 const messages=[{role:'system',content:agent.rules+(correction?'\nCorrect this output validation error: '+String(correction).slice(0,1500):'')},{role:'user',content:data}];
 const estimatedTokens=require('../../profile-capacity.cjs').estimate({messages,format:schema},model.capacity);
 if(estimatedTokens+model.outputTokens+512>model.contextTokens)throw Object.assign(Error('The saved story exceeds the selected re-grooming model capacity; content was preserved.'),{code:'PROMPT_CONTEXT_LIMIT',status:413});
 return {messages,estimatedTokens,contextHash:hash(data),provenance:{storyId:context.story.id,storyVersion:context.story.lockVersion,sources:[]}};
}
function validateOutput(_key,output,context){
 contextFor(_key,context);
 return agent.normalize(output,context.fields||{current:{priority:'Normal',story_points:null,category:null}},context.story);
}
async function inferValidated({key,instructions,context,model,infer,checkAccess,entry,protectedRules}){
 await checkAccess();const request=assemble({instructions,context,model,entry,protectedRules});
 const result=await infer({...request,attempt:0,schema:schemaFor(),model});await checkAccess();
 if(result.done_reason==='length')throw Error('Re-grooming output was truncated.');
 const output=require('../../grooming-validation.cjs').parse(result.message?.content??result.response);
 return {output:validateOutput(key,output,context),request,result};
}
module.exports={contextFor,schemaFor,assemble,validateOutput,inferValidated};
