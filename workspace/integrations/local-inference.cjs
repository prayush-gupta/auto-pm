'use strict';
const library=require('../local-library.cjs');
const {hash}=require('../planning-modes.cjs');
const {randomUUID}=require('node:crypto');
function binding(settings,model){
 const pin=library.binding(settings,model);
 if(!['ollama','llama.cpp'].includes(pin.runtime)||pin.runtime==='llama.cpp'&&(!pin.id||!pin.revision))
  throw Error('Register verified local weights for this runtime before approval.');
 return {runtime:pin.runtime,model,revision:pin.revision??null,weights:pin.id??null,configuration:hash(pin)};
}
function provider(job){
 const pin=job.correlation?.local_runtime;
 if(pin===undefined)return 'ollama';
 if(!pin||!/^[a-f0-9]{64}$/.test(pin.configuration))throw Error('Missing local runtime identity.');
 if(job.key_id||pin.model!==job.model||!['llama.cpp','ollama'].includes(pin.runtime)||
    pin.runtime==='llama.cpp'&&![pin.revision,pin.weights].every(x=>/^[a-f0-9]{64}$/.test(x)))
  throw Error('Local runtime binding changed.');
 return pin.runtime==='llama.cpp'?'llamacpp':'ollama';
}
function convert(input,model){
 if(input?.model!==model||!Array.isArray(input.messages)||!input.messages.length||
    (input.n!=null&&input.n!==1)||input.tools?.some(t=>t.type!=='function'||!t.function?.name))
  throw Error('Invalid local completion.');
 const messages=input.messages.map(m=>{
  if(!['user','system','assistant','tool'].includes(m.role))throw Error('Unsupported message role.');
  let content=m.content??'';
  if(Array.isArray(content)&&content.every(p=>p.type==='text'&&typeof p.text==='string'))content=content.map(p=>p.text).join('');
  if(typeof content!=='string')throw Error('Text messages required.');
  return {role:m.role,content,...(m.tool_call_id?{tool_call_id:m.tool_call_id}:{}),
   ...(m.tool_calls?{tool_calls:m.tool_calls.map(c=>({id:c.id,type:'function',function:{name:c.function.name,
    arguments:typeof c.function.arguments==='string'?JSON.parse(c.function.arguments):c.function.arguments}}))}:{})};
 });
 const options={};
 for(const k of ['temperature','top_p','seed','stop'])if(input[k]!=null)options[k]=input[k];
 const limit=input.max_completion_tokens??input.max_tokens;
 if(limit!=null){
  if(!Number.isSafeInteger(limit)||limit<1)throw Error('Invalid output limit.');
  options.num_predict=limit;
 }
 const body={model,messages,options};
 if(input.tools?.length)body.tools=input.tools;
 if(input.tool_choice)body.tool_choice=input.tool_choice;
 if(input.response_format){
  const f=input.response_format;
  body.format=f.type==='json_object'?'json':f.type==='json_schema'&&f.json_schema?.schema;
  if(!body.format)throw Error('Unsupported structured output.');
 }
 return body;
}
async function complete({job,scope,input,broker,settings,authorize,signal,role='develop'}){
 const pin=job.correlation?.local_runtime;
 if(!pin||!broker||job.key_id||job.policy?.cloud_authorized!==false||
    JSON.stringify(job.policy.allowed_providers)!=='["ollama"]')throw Error('Local broker required.');
 provider(job);
 const check=async()=>{
  if(!await authorize()||hash(binding(settings(),job.model))!==hash(pin))throw Error('Execution authority changed.');
 };
 await check();
 const body=convert(input,job.model);
 // Ollama uses the function name to associate results. OpenAI-compatible
 // llama.cpp consumes the original call ID instead.
 if(pin.runtime==='ollama'){
  const names=new Map();
  for(const m of body.messages){
   for(const call of m.tool_calls??[])if(call.id)names.set(call.id,call.function.name);
   if(m.role==='tool'&&names.has(m.tool_call_id))m.tool_name=names.get(m.tool_call_id);
  }
 }
 const deadline=AbortSignal.timeout(require('../timeout-policy.cjs').get('opencode.inference'));
 signal=signal?AbortSignal.any([signal,deadline]):deadline;
 const result=await broker('chat',body,{role,projectId:scope.featureId,signal,beforeDispatch:check,
  expectedLocalBinding:pin.configuration,modelBinding:{provider:'ollama',model:job.model}});
 await check();
 if(result.model!==job.model||!result.done||!result.message)throw Error('Unverified local result.');
 const {content,tool_calls}=result.message;
 if(result.done_reason==='length'&&tool_calls?.length)throw Error('Truncated tool call.');
 if(result.done_reason==='tool_calls'&&!tool_calls?.length)throw Error('Missing tool call.');
 const message={role:'assistant',content:content??''};
 if(tool_calls?.length)message.tool_calls=tool_calls.map((c,index)=>{
  if(!body.tools?.some(t=>t.function.name===c.function.name))throw Error('Unknown tool.');
  return {index,id:c.id||'call_'+randomUUID(),type:'function',function:{name:c.function.name,arguments:JSON.stringify(c.function.arguments)}};
 });
 const usage=Number.isInteger(result.prompt_eval_count)&&Number.isInteger(result.eval_count)?
  {prompt_tokens:result.prompt_eval_count,completion_tokens:result.eval_count,total_tokens:result.prompt_eval_count+result.eval_count}:undefined;
 return {id:'chatcmpl-'+randomUUID(),object:'chat.completion',model:job.model,created:Math.floor(Date.now()/1000),
  choices:[{index:0,message,finish_reason:tool_calls?.length?'tool_calls':result.done_reason==='length'?'length':'stop'}],usage};
}
module.exports={binding,provider,convert,complete};
