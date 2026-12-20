'use strict';
const {definition}=require('./catalog.cjs');
const budgets=require('../profile-capacity.cjs');
const implementations=new Map([['groom:2:3',require('./versions/grooming-v3.cjs')],['regroom:1:1',require('./versions/regrooming-v1.cjs')],['groom:1:1',require('./versions/grooming-v1.cjs')],['groom:1:2',require('./versions/grooming-v2.cjs')],['plan:1:1',require('./versions/planning-v1.cjs')],['plan:2:2',require('./versions/planning-v2.cjs')],['assistant:1:1',require('./versions/assistant-v1.cjs')],['application:1:1',require('./versions/application-v1.cjs')],['application:1:2',require('./versions/application-v2.cjs')]]);
function implementation(entry){
 const result=implementations.get((entry.adapter||entry.key.split('.')[0])+':'+entry.contractVersion+':'+entry.builderVersion);
 if(!result)throw Object.assign(Error('Stored contract/builder implementation is unavailable. Restart with current configuration.'),{status:409,code:'PROMPT_RESTART_REQUIRED'});
 return result;
}
function assemble(options){
 const entry=options.entry||definition(options.key),impl=implementation(entry),request=impl.assemble({...options,entry});
 if(options.model?.capacity){
  const schema=options.schema??impl.schemaFor(options.key,options.context);
  budgets.check({...options.model.capacity,outputTokens:request.outputTokens??options.model.outputTokens},{messages:request.messages,format:schema});
 }
 return request;
}
// When a versioned builder stops before returning messages, render a preview
// only. The preview budget must never reach a provider or a saved assignment.
function prepareRetry(options,project,manual){
 const recovery=require('../model-retry.cjs');
 const {model,entry}=options;
 let failure,preview,render=model;
 try{preview=assemble(options);}
 catch(error){
  if(!['PROMPT_CONTEXT_LIMIT','PROFILE_INPUT_TOO_LARGE'].includes(error.code))throw error;
  failure=error;
  render={...model,capacity:undefined,contextTokens:Number.MAX_SAFE_INTEGER};
  preview=assemble({...options,model:render});
 }
 const named=fn=>request=>recovery.withSubject({task:entry.key},()=>fn(request));
 if(!failure&&!manual)return {preview,model,infer:named};
 return {preview,model:render,infer:invoke=>async request=>{
  const fn=named(invoke);
  const body={messages:request.messages,format:request.schema,model:model.id,options:{num_ctx:model.contextTokens,num_predict:model.outputTokens}};
  const send=(input,attempt)=>recovery.withAttempt(project,attempt,()=>fn({...request,
   messages:input.messages,model,outputTokens:model.outputTokens}));
  if(manual){
   const attempt=manual;
   manual=null;
   return send(body,attempt);
  }
  if(!failure)return fn(request);
  if(model.capacity&&require('../document-input.cjs').enabled()){
   const cap={...model.capacity,contextTokens:model.contextTokens,outputTokens:model.outputTokens};
   const fitted=require('../document-input.cjs').autoFit(cap,body);
   if(fitted!==body)Object.assign(body,fitted);
   if(fitted!==body&&budgets.estimate(fitted,cap)<=cap.contextTokens-cap.outputTokens-cap.marginTokens){
    return fn({...request,messages:fitted.messages,model,outputTokens:model.outputTokens,estimatedTokens:budgets.estimate(fitted,cap)});
   }
  }
  return recovery.run('chat',body,{projectId:project,role:entry.role,promptKey:entry.key,modelBinding:model},(input,attempt)=>{
   if(!attempt.explicitRetry){
    if(model.capacity){
     const cap={...model.capacity,contextTokens:model.contextTokens,outputTokens:model.outputTokens};
     require('../retry-budget.cjs').record(input,cap);
     budgets.check(cap,input);
    }
    throw failure;
   }
   return send(input,attempt);
  });
 }};
}
async function inferValidated(options){
 const entry=options.entry||definition(options.key),schema=options.key==='groom.story'?require('../grooming-input.cjs').schema(options.schema):options.schema,impl=implementation(entry);
 const infer=async request=>{
  if(request.model.capacity)budgets.check({...request.model.capacity,outputTokens:request.model.outputTokens},{messages:request.messages,format:request.schema});
  return options.infer(request);
 };
 if(!['groom.story','groom.tasks'].includes(options.key))return impl.inferValidated({...options,schema,entry,infer});
 await options.checkAccess();
 const request=impl.assemble({...options,schema,entry});
 const result=await infer({...request,attempt:0,schema,model:{...options.model,outputTokens:request.outputTokens??options.model.outputTokens}});
 await options.checkAccess();
 if(result.done_reason==='length')throw Object.assign(Error('Grooming response was truncated.'),{code:'GROOMING_OUTPUT_TRUNCATED'});
 const output=result.message?require('../grooming-validation.cjs').parse(result.message.content):result;
 if(options.key==='groom.tasks'){
  // Valid task plans retain their publication schema. Invalid generated plans
  // carry their original output to prepare(), which reports without publishing.
  try{return {output:impl.validateOutput(options.key,structuredClone(output),options.context,schema,entry),request,result};}
  catch(error){return {output:{...output,validation_report:{mode:'advisory',approval_required:true,findings:[error.message]}},request,result};}
 }
 return {output:validateOutput(options.key,output,options.context,schema,entry),request,result};
}
function contextFor(key,input,entry=definition(key)){return implementation(entry).contextFor(key,input,entry);}
function validateOutput(key,output,context,schema,entry=definition(key)){
 const impl=implementation(entry),bound=key==='groom.story'?require('../grooming-input.cjs').schema(schema):schema;
 if(key!=='groom.story')return impl.validateOutput(key,output,context,bound,entry);
 impl.contextFor(key,context,entry);
 return require('../grooming-validation.cjs').output(output,context,()=>impl.validateOutput(key,structuredClone(output),context,bound,entry));
}
module.exports={assemble,prepareRetry,inferValidated,contextFor,validateOutput,validateSchema:require('./versions/grooming-v1.cjs').validateSchema,implementation};
