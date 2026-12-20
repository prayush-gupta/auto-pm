'use strict';

// Ollama advertises the model's architecture limit, not the size this host can run.
// A deployment may set a measured runtime ceiling per provider endpoint and model.
const cache=new Map();
const tokenizer=require('./local-tokenizer.cjs');
const policy=require('./model-capacity-defaults.json');
const MAX_CONTEXT=policy.maxContextTokens,MAX_OUTPUT=policy.maxOutputTokens,DEFAULT_LOCAL_CONTEXT=policy.localContextTokens;
function localName(model){
 const short=model.replace(/^(?:registry\.ollama\.ai\/(?:library\/)?|library\/)/,'');
 return short.split('/').at(-1).includes(':')?short:short+':latest';
}
const failure=(code,message,status=409)=>Object.assign(Error(message),{code,status,noRetry:true});
const keyFor=(provider,endpoint,model)=>JSON.stringify([provider,endpoint,provider==='ollama'?localName(model):model]);
const endpointFor=value=>{
 const url=new URL(value);
 if(!['http:','https:'].includes(url.protocol)||url.username||url.password||url.search||url.hash)throw Error('Invalid model capacity endpoint.');
 return url.href.replace(/\/+$/,'');
};
function integer(value,min,max,label){
 if(!Number.isSafeInteger(value)||value<min||value>max)throw Error(label+' must be an integer from '+min+' to '+max+'.');
 return value;
}
function normalize(raw=[]){
 if(!Array.isArray(raw)||raw.length>200)throw Error('Model capacities must be an array of at most 200 records.');
 const seen=new Set();
 return raw.map(row=>{
  if(!row||!['ollama','openai_compatible'].includes(row.provider)||typeof row.model!=='string'||!row.model.trim()||row.model.length>512||
   Object.keys(row).some(k=>!['provider','endpoint','model','contextTokens','outputTokens'].includes(k)))throw Error('Invalid model capacity record.');
  const {provider,model}=row,endpoint=endpointFor(row.endpoint);
  const contextTokens=integer(row.contextTokens,512,MAX_CONTEXT,'Context capacity');
  const outputTokens=integer(row.outputTokens,1,Math.min(MAX_OUTPUT,contextTokens-policy.minimumMarginTokens),'Output capacity');
  const key=keyFor(provider,endpoint,model);
  if(seen.has(key))throw Error('Duplicate model capacity for this endpoint and model.');
  seen.add(key);
  return {provider,endpoint,model,contextTokens,outputTokens};
 });
}
async function advertised(model,url,fetcher,signal){
 const key=keyFor('ollama',url,model),prior=cache.get(key);
 if(prior&&Date.now()-prior.at<60000)return prior.value;
 signal?.throwIfAborted();
 let data;
 try{
  const response=await fetcher(url+'/api/show',{method:'POST',redirect:'error',headers:{'Content-Type':'application/json'},body:JSON.stringify({model}),signal});
  if(response.ok)data=await response.json();
 }catch(error){if(signal?.aborted)throw signal.reason;}
 if(!data)return null;
 const info=data.model_info||{};
 // Only architecture metadata for the selected text model. Auxiliary vision or
 // draft-model metadata does not define the primary text window.
 const arch=info['general.architecture'];
 const values=arch?[info[arch+'.context_length']]:Object.entries(info).filter(([key])=>key.endsWith('.context_length')).map(([,value])=>value);
 const valid=values.filter(value=>Number.isSafeInteger(value)&&value>=512&&value<=MAX_CONTEXT);
 const context=valid.length?Math.min(...valid):null;
 const configured=typeof data.parameters==='string'?Number(data.parameters.match(/^num_ctx\s+(\d+)\s*$/m)?.[1]):NaN;
 const value={context,modelDefault:Number.isSafeInteger(configured)&&configured>=512&&configured<=MAX_CONTEXT?configured:null};
 const count=await tokenizer.load(data,url,model,fetcher,signal);
 if(count)value[tokenizer.counter]=count;
 if(cache.size>=512&&!cache.has(key))cache.delete(cache.keys().next().value);
 cache.set(key,{value,at:Date.now()});
 return value;
}
function describe(provider,model,metadata,explicit){
 if(!metadata?.context&&!explicit)
  throw failure('MODEL_CAPACITY_UNKNOWN','Capacity is unknown for '+model+'. Restore local model discovery or configure context and output limits for this provider endpoint and model.');
 const advertisedContextTokens=metadata?.context??null;
 const runtimeContext=explicit?.contextTokens??metadata?.modelDefault??DEFAULT_LOCAL_CONTEXT;
 const contextTokens=Math.min(advertisedContextTokens??runtimeContext,runtimeContext);
 const marginTokens=Math.max(policy.minimumMarginTokens,Math.min(policy.maximumMarginTokens,Math.ceil(contextTokens/policy.marginDivisor)));
 const outputTokens=Math.min(explicit?.outputTokens??Math.max(1,Math.floor(contextTokens/policy.defaultOutputDivisor)),contextTokens-marginTokens-1);
 return {...(metadata?.[tokenizer.counter]?{[tokenizer.counter]:metadata[tokenizer.counter]}:{}),
  provider,model,contextTokens,outputTokens,marginTokens,advertisedContextTokens,
  source:explicit?'configured':metadata.modelDefault?'ollama_model_default':'conservative_local_default',
  ...(advertisedContextTokens&&runtimeContext>advertisedContextTokens?{limitedBy:'ollama_model_metadata'}:{})};
}
function configured(settings,provider,endpoint,model){
 return normalize(settings.modelCapacities).find(row=>keyFor(row.provider,row.endpoint,row.model)===keyFor(provider,endpoint,model));
}
async function resolve(binding,settings,{fetcher=require('./http-client.cjs').fetch,signal=require('./project-control.cjs').signal()}={}){
 const provider=binding.provider||'ollama',model=binding.model||binding.id;
 const endpoint=endpointFor(provider==='ollama'?settings.ollamaUrl:binding.base_url);
 const explicit=configured(settings,provider,endpoint,model);
 const metadata=provider==='ollama'?await advertised(model,endpoint,fetcher,signal):null;
 signal?.throwIfAborted();
 return describe(provider,model,metadata,explicit);
}
function target(value,fallback,label){
 if(value===undefined||value==='auto')return fallback;
 if(!Number.isSafeInteger(value)||value<1||value>MAX_CONTEXT)
  throw failure('MODEL_CAPACITY_INVALID',label+' must be a positive integer or auto.');
 return value;
}
function limits(capacity,requested={}){
 const contextTokens=Math.min(target(requested.contextTokens,capacity.contextTokens,'Requested context'),capacity.contextTokens);
 const outputTokens=Math.min(target(requested.outputTokens,capacity.outputTokens,'Requested output'),capacity.outputTokens);
 if(outputTokens+capacity.marginTokens>=contextTokens)
  throw failure('MODEL_OUTPUT_LIMIT','Requested output leaves no room for input and the estimation margin. Reduce the requested output or configure a larger verified context.',413);
 return {...capacity,contextTokens,outputTokens};
}
function estimate(input,capacity){
 return inputBudget(capacity,input).estimatedInputTokens;
}
function inputBudget(capacity,input){
 return tokenizer.measure(capacity,input);
}
function check(capacity,input,count){
 const measuredTokens=Number.isSafeInteger(count)&&count>0;
 const measurement=measuredTokens?{estimatedInputTokens:count,estimation:'llama_template_tokenizer'}:inputBudget(capacity,input);
 const {estimatedInputTokens}=measurement;
 if(estimatedInputTokens+capacity.outputTokens+capacity.marginTokens>capacity.contextTokens)
  throw failure('PROMPT_CONTEXT_LIMIT','Required input ('+measurement.estimation+') '+estimatedInputTokens+' tokens, plus '+capacity.outputTokens+' for output and '+capacity.marginTokens+' for margin, above the '+capacity.contextTokens+'-token effective context. Narrow the approved input scope, lower the requested output, or select a larger verified model.',413);
 return {...measurement,measuredTokens};
}
function prepare(capacity,body,{selectInput,taskLimits,role,ignoreEstimate,summarizeContext}={}){
 const summarize=summarizeContext??require('./document-input.cjs').enabled();
 body=require('./research-prompt.cjs').request(body,role,summarize);
 const smallest=(requested,cap)=>cap===undefined||cap==='auto'?requested:requested===undefined||requested==='auto'?cap:
  Math.min(target(requested,Infinity,'Requested tokens'),target(cap,Infinity,'Project tokens'));
 const budget=limits(capacity,{
  contextTokens:smallest(body.options?.num_ctx,taskLimits?.contextTokens),
  outputTokens:smallest(body.options?.num_predict,taskLimits?.outputTokens),
 });
 if(selectInput&&!ignoreEstimate)body=require('./research-prompt.cjs').request(selectInput(budget,body),role,summarize);
 if(!ignoreEstimate)body=require('./inference-orchestrator.cjs').fit(budget,body,summarizeContext);
 require('./retry-budget.cjs').record(body,budget);
 const {_modelBinding,...request}=body;
 return {body:{...request,options:{...body.options,num_ctx:budget.contextTokens,num_predict:budget.outputTokens}},budget};
}
// For document generation the configured output is a ceiling. Preserve the
// complete prompt, the margin and at least 1024 tokens for a structured reply.
function fitReply(budget,input,role,count){
 const tokens=Number.isSafeInteger(count)&&count>0?count:inputBudget(budget,input).estimatedInputTokens;
 const outputTokens=require('./inference-orchestrator.cjs').reply(budget,tokens,role);
 const fitted={...budget,outputTokens};
 return {...fitted,...check(fitted,input,count)};
}
function admit(capacity,input,options={}){
 const {body,budget}=prepare(capacity,input,options);
 if(options.ignoreEstimate===true)return {body,budget};
 const fitted=fitReply(budget,body,options.role);
 body.options.num_predict=fitted.outputTokens;
 return {body,budget:fitted};
}
function fits(capacity,input){return inputBudget(capacity,input).estimatedInputTokens+capacity.outputTokens+capacity.marginTokens<=capacity.contextTokens;}
function optional(capacity,required,items,render){
 check(capacity,render(required,[]));
 const selected=[];
 for(const item of items){
  try{if(fits(capacity,render(required,[...selected,item])))selected.push(item);}
  catch(error){if(error.code!=='PROMPT_CONTEXT_LIMIT')throw error;}
 }
 return selected;
}
function runnerSource(capacity,body){
 if(fits(capacity,body))return body;
 if(body.messages?.length!==2)return body;
 const [system,user]=body.messages;
 if(system.role!=='system'||user.role!=='user')return body;
 let context;
 try{context=JSON.parse(user?.content);}catch{return body;}
 if(!context?.story||!context.source||Object.getPrototypeOf(context.source)!==Object.prototype)return body;
 const approved=new Set(Object.values(context.architecture?.context?.files||{}));
 const entries=Object.entries(context.source);
 const required=Object.fromEntries(entries.filter(([path])=>approved.has(path)));
 const withSources=selected=>({...body,messages:[system,{...user,content:JSON.stringify({...context,source:{...required,...Object.fromEntries(selected)}})}]});
 return withSources(optional(capacity,required,entries.filter(([path])=>!approved.has(path)),(_,selected)=>withSources(selected)));
}
async function capacity(model,url,fetcher,settings){
 const runtime=settings??require('./runtime.cjs').current();
 return (await resolve({model},{...runtime,ollamaUrl:url},{fetcher})).contextTokens;
}
function known(model,url,settings={}){
 const endpoint=endpointFor(url),entry=cache.get(keyFor('ollama',endpoint,model));
 const metadata=entry&&Date.now()-entry.at<60000?entry.value:null;
 const explicit=configured(settings,'ollama',endpoint,model);
 return metadata?.context||explicit?describe('ollama',model,metadata,explicit):undefined;
}
function materialize(tuning,budget){
 const context=typeof budget==='number'?budget:budget.contextTokens;
 const output=typeof budget==='number'?Math.floor(context/policy.defaultOutputDivisor):budget.outputTokens;
 const result={...tuning};
 for(const [key,value] of Object.entries(result)){
  if(key.endsWith('OutputTokens')||key==='outputTokens')result[key]=Math.min(value==='auto'?Infinity:value,output);
  else if(key.endsWith('ContextTokens')||key==='contextTokens')result[key]=Math.min(value==='auto'?Infinity:value,context);
  else if(key==='groomingSourceBudget'||key==='groomingExcerptChars')result[key]=Math.min(value==='auto'?Infinity:value,Math.floor(context/2));
  else if(key==='groomingSourceLimit'||key==='blockerEvidenceCount')result[key]=Math.min(value==='auto'?Infinity:value,Math.max(1,Math.floor(context/512)));
  else if(key==='blockerExcerptChars'&&value==='auto')result[key]=Math.floor(context/4);
 }
 return result;
}
async function options(tuning,model,runtime,{contextKey='contextTokens',outputKey='outputTokens',messages,prompt,system,format,fetcher,role,summarizeContext}={}){
 const resolved=await resolve({model},runtime,{fetcher});
 const validate=runtime.inferenceRuntime==='llama.cpp'?prepare:admit;
 return validate(resolved,{model,messages,prompt,system,format,options:{num_ctx:tuning[contextKey],num_predict:tuning[outputKey],temperature:tuning.temperature}},{role,summarizeContext}).body.options;
}
module.exports={normalize,resolve,limits,estimate,inputBudget,check,fitReply,prepare,admit,optional,runnerSource,capacity,known,materialize,options};
