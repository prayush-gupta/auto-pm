const {fetch}=require('./http-client.cjs');
const crypto = require('node:crypto');
const {AsyncLocalStorage}=require('node:async_hooks');
const runtime=require('./runtime.cjs');
const {requireInstalledModel}=require('./agent-models.cjs');
const policyStore=new AsyncLocalStorage();
const promptProjectStore=new AsyncLocalStorage(),promptActorStore=new AsyncLocalStorage();
let projectPromptPool;
let localBroker,brokerOperationsPool;
function configureModelBroker(infer,{pool}={}){localBroker=infer;brokerOperationsPool=pool;}
async function retainedInference({pool,projectId,actor,trigger,role,body,beforeDispatch}){
 if(!localBroker?.retainedResults)throw Error('Retained model broker required');
 await beforeDispatch?.();
 return require('./model-operations.cjs').serviceInference(brokerOperationsPool||pool,localBroker,runtime.current,{projectId,actor,trigger,kind:'chat',role,body,beforeDispatch});
}
function cfg(){return runtime.current()}
function selectLocalChatModel(project,role){
  return require('./model-bindings.cjs').selected(project,role,cfg().chatModel).model;
}
function executionSettings(){return require('./execution-settings.cjs').resolve(policyStore.getStore());}
function usingProject(p,fn){
  const settings=p?.content?.settings??{};
  const run=()=>policyStore.run(settings,()=>promptProjectStore.run(p,fn));
  const tuning=require('./public/execution-settings.js').expand(cfg().executionSettings,settings.executionSettings);
  if(Object.values(tuning).includes('auto')){
   const model=selectLocalChatModel(settings);
   if(require('./model-bindings.cjs').selected(settings,null,model).key_id)return run();
   return require('./profile-capacity.cjs').capacity(model,cfg().ollamaUrl,undefined,cfg()).then(run);
  }
  return run();
}
async function localInference(kind,body,role,operationId,signal,{selectInput,localOnly=false,assignment,ignoreEstimate=false,explicitRetry=false,workPackage}={}){
  signal?.throwIfAborted();
  if(process.env.AUTO_PM_IAM_MODE==='enforce'&&!require('./iam/context.cjs').storage.getStore()?.request&&!require('./iam/context.cjs').storage.getStore()?.service)throw Error('Authenticated application action required');
  const project=promptProjectStore.getStore(),projectId=project?.id||require('./tracing.cjs').projectId();
  const override={...(assignment?{testAssignment:assignment}:{}),...(ignoreEstimate?{ignoreEstimate:true}:{}),...(explicitRetry?{explicitRetry:true}:{})};
  const chosen=kind==='embed'?null:projectId&&localBroker&&brokerOperationsPool?await require('./model-bindings.cjs').resolve(brokerOperationsPool,cfg(),projectId,role,{model:body.model,...override}):assignment??require('./model-bindings.cjs').selected(policyStore.getStore(),role,body.model);
  if(localOnly&&chosen?.key_id)throw Error('Research requires a local binding.');
  if(chosen?.key_id){
   if(!localBroker)throw Error('Closed models require the Workspace broker.');
   return localBroker(kind,body,{role,operationId,projectId,signal,selectInput,...(workPackage?{workPackage}:{}),...override});
  }
  if(typeof body?.model!=='string'||!body.model||/^(?:openrouter:)|(?:-cloud|:cloud)$/i.test(body.model))
    throw Error('Choose an installed local Ollama model');
  const settings=cfg();
  await requireInstalledModel(body.model,settings);
  return require('./live-desk-model.cjs').instrument({projectId:require('./tracing.cjs').projectId(),role,kind,structured:!!body.format,streaming:!localBroker||!!localBroker.streaming,modelName:body.model},async()=>{
   if(localBroker)return localBroker(kind,body,{role,projectId,operationId,ollamaUrl:settings.ollamaUrl,selectInput,...(workPackage?{workPackage}:{}),...override,...(localOnly?{localOnly:true,modelBinding:{provider:'ollama',model:body.model}}:{}),...(signal?{signal}:{})});
   if(kind!=='embed'&&settings.inferenceRuntime==='llama.cpp')throw Error('Enable the Workspace model broker for llama.cpp.');
   const budgets=require('./profile-capacity.cjs');
   const admitted=kind==='embed'?body:budgets.admit(await budgets.resolve({model:body.model},settings,{signal}),body,{role,selectInput,ignoreEstimate}).body;
   const request=kind==='chat'?{...admitted,stream:true}:admitted;
   return post(settings.ollamaUrl+'/api/'+kind,request);
  });
}
async function readChatStream(response){
  const decoder=new TextDecoder();
  let pending='',content='',final;
  async function consume(line){
    if(!line.trim())return;
    if(final)throw Error('Ollama sent data after completing the response');
    const part=JSON.parse(line);
    if(part.error)throw Error(String(part.error));
    content+=part.message?.content||'';
    await require('./live-desk-model.cjs').observe(content,{model:part.model,reasoning_separate:!!part.message?.thinking});
    if(part.done===true)final=part;
  }
  for await(const chunk of response.body){
    pending+=decoder.decode(chunk,{stream:true});
    const lines=pending.split('\n');
    pending=lines.pop();
    for(const line of lines)await consume(line);
  }
  await consume(pending+decoder.decode());
  if(!final)throw Error('Ollama stream ended before completing the response');
  return {...final,message:{...final.message,content}};
}
async function post(url, data, headers={}) {
  if(process.env.AUTO_PM_IAM_MODE==='enforce'&&!require('./iam/context.cjs').storage.getStore()?.request&&!require('./iam/context.cjs').storage.getStore()?.service)throw Error('Authenticated application action required');
  const {withSpan}=require('./telemetry.cjs');
  const endpoint=new URL(url);
  const path=endpoint.pathname;
  const provider=/^\/api\/(?:chat|embed|generate)$/.test(path)?'ollama':undefined;
  const service=path==='/api/chat'||path==='/api/embed'?'Ollama':
    endpoint.host;
  const spanName=path==='/api/chat'?'gen_ai.chat':path==='/api/embed'?'gen_ai.embeddings':'http.post';
  return withSpan(spanName,{
    'gen_ai.operation.name':path==='/api/chat'?'chat':path==='/api/embed'?'embeddings':undefined,
    'gen_ai.provider.name':provider,
    'gen_ai.system':provider,
    'gen_ai.request.model':data?.model,
    'http.request.method':'POST',
    'url.path':path
  },async span=>{
    try{
      if(provider==='ollama'&&path!=='/api/embed')require('./live-desk-model.cjs').begin();
      const response=await fetch(url,{method:'POST',headers:{'Content-Type':'application/json',...headers},body:JSON.stringify(data),redirect:'error'});
      span.setAttribute('http.response.status_code',response.status);
      if(!response.ok){
        const error=Object.assign(Error(service+' '+path+' returned HTTP '+response.status),{statusCode:response.status,...(provider?{code:'OLLAMA_ERROR'}:{})});
        if(path==='/api/chat'){
          try{
            const {error:detail}=await response.json();
            if(typeof detail==='string'){
              const category=detail.match(/context length|out of memory|model runner|llama.server|context cancel(?:ed|led)|timed out|unexpectedly stopped/i);
              if(category)error.providerDetail=category[0];
            }
          }catch{}
        }
        throw error;
      }
      const result=path==='/api/chat'&&data.stream===true&&response.headers.get('content-type')?.includes('ndjson')
        ?await readChatStream(response):await response.json();
      if(Number.isInteger(result.prompt_eval_count))span.setAttribute('gen_ai.usage.input_tokens',result.prompt_eval_count);
      if(Number.isInteger(result.eval_count))span.setAttribute('gen_ai.usage.output_tokens',result.eval_count);
      if(Number.isInteger(result.prompt_tokens))span.setAttribute('gen_ai.usage.input_tokens',result.prompt_tokens);
      if(Number.isInteger(result.completion_tokens))span.setAttribute('gen_ai.usage.output_tokens',result.completion_tokens);
      if(Array.isArray(data?.input))span.setAttribute('gen_ai.request.input_count',data.input.length);
      return result;
    }catch(error){
      if(error instanceof TypeError){
        const code=error.cause?.code;
        const detail=typeof code==='string'&&/^[A-Z][A-Z0-9_]{1,63}$/.test(code)?' ('+code+')':'';
        throw new Error('Connection to '+service+' '+path+' failed'+detail+'.',{cause:error});
      }
      throw error;
    }
  });
}
let systemPromptPool;
function configureSystemPrompts(pool){systemPromptPool=pool;}
function chatLimits(options={}){
  const projectSettings=policyStore.getStore();
  const tuning=executionSettings();
  const overrides={...cfg().executionSettings,...projectSettings?.executionSettings};
  const phase=options.executionPhase==='foundation'||options.role==='architecture'?'architecture':options.role==='reviewer'?'review':options.role==='writer'||options.role==='backlog'?'writer':null;
  const contextKey=options.executionPhase==='revision'?'revisionContextTokens':phase?phase+'ContextTokens':'contextTokens';
  const outputKey=phase?phase+'OutputTokens':'outputTokens';
  const context=tuning.profile?tuning[contextKey]:phase==='architecture'?tuning[contextKey]:overrides[contextKey]??overrides.contextTokens??options.context??tuning[contextKey];
  const output=tuning.profile?tuning[outputKey]:phase==='architecture'?tuning[outputKey]:overrides[outputKey]??overrides.outputTokens??options.output??tuning[outputKey];
  const requestedOutput=output==='auto'&&options.maxOutputTokens===undefined?'auto':
    require('./output-budget.cjs').cap(output==='auto'?Infinity:output,options.maxOutputTokens);
  return {context,output:requestedOutput,tuning};
}
async function chat(system, messages, json=false, options={}) {
  const sections=options.schema?.properties?.sections?.required;
  const section=sections?.length===1?sections[0]:options.section;
  return require('./model-retry.cjs').withSubject({task:options.promptKey,section,workPackage:options.workPackageId},
    ()=>chatWithSubject(system,messages,json,options));
}
async function chatWithSubject(system,messages,json,options){
  const sharedGuidance=promptProjectStore.getStore()?.sharedGuidance;
  if(sharedGuidance&&!options.payload?.sharedGuidance){
    const copy=messages.map(message=>({...message}));
    const last=copy.at(-1);
    let embedded=false;
    if(last?.role==='user')try{const payload=JSON.parse(last.content);if(payload&&typeof payload==='object'&&!Array.isArray(payload)){
      if(!payload.sharedGuidance)last.content=JSON.stringify({...payload,sharedGuidance});embedded=true;
    }}catch{}
    if(!embedded)copy.push({role:'user',content:JSON.stringify({sharedGuidance})});
    messages=copy;
  }
  if(['intake','webResearch','research'].includes(options.role)||/^(doc|research|intake)\./.test(options.promptKey||'')){
   const {cleanMessage,stripLinks}=require('./research-prompt.cjs');
   messages=messages.map(cleanMessage);
   system=stripLinks(system);
  }
  const menu=require('./model-retry.cjs');
  const review=options[menu.reviewRequest];
  let reviewed;
  if(review){
    const binding=require('./model-bindings.cjs').selected(policyStore.getStore(),options.role,cfg().chatModel);
    const limits=chatLimits(options);
    reviewed=await menu.reviewChat(promptProjectStore.getStore()?.id,{model:binding.model,
      messages:[{role:'system',content:system},...messages],format:options.schema,
      options:{num_ctx:limits.context,num_predict:limits.output}},options,review,binding.key_id);
  }
  if(options.promptKey&&require('./project-prompts/application.cjs').enabled()){
    const retry=reviewed??require('./document-retry.cjs').step(options,system);
    const model=selectLocalChatModel(policyStore.getStore(),options.role);
    if(retry.input!==undefined)messages=[...messages.slice(0,-1),{role:'user',content:retry.input}];
    const limits=chatLimits(options);
    retry.capture?.({model,messages:[{role:'system',content:system},...messages],format:options.schema,
     options:{num_ctx:limits.context,num_predict:limits.output}},!!require('./model-bindings.cjs').selected(policyStore.getStore(),options.role,model)?.key_id);
    if(retry.prepare)throw Object.assign(Error('Rebuilt the next input for retry. No model request was sent.'),{noRetry:true,code:'RETRY_PREPARED'});
    const manualRetry=retry.input===undefined?undefined:{ignoreEstimate:retry.ignoreEstimate,replacement:retry.assignment};
    return require('./project-prompts/application.cjs').run(system,messages,{...options,manualRetry});
  }
  if(systemPromptPool)system=await require('./planning-v2/prompts.cjs').resolve(systemPromptPool,system);
  const conversation=[{role:'system',content:system},...messages];
  const decode=content=>{
    if(typeof content!=='string'||!content.trim())throw Object.assign(Error('Model returned an empty response'),{code:'EMPTY_MODEL_RESPONSE'});
    if(!json)return content;
    try{return JSON.parse(content)}
    catch(error){
      throw Object.assign(Error('The model returned malformed JSON.',{cause:error}),{code:'INVALID_MODEL_JSON',...(require('./model-bindings.cjs').selected(policyStore.getStore(),options.role,cfg().chatModel).key_id?{noRetry:true,providerError:true}:{})});
    }
  };
  const projectSettings=policyStore.getStore();
  const {context,output,tuning}=chatLimits(options);
  const retry=reviewed??require('./document-retry.cjs').step(options,system);
  const binding=retry.assignment??require('./model-bindings.cjs').selected(projectSettings,options.role,cfg().chatModel);
  const model=binding.model;
  if(retry.input!==undefined)conversation[conversation.length-1]={role:'user',content:retry.input};
  if(tuning.conciseDrafts)conversation[0].content+=' Keep the response concise while including every required field and section.';
  const conversationBody={model,stream:false,think:tuning.thinking,...(json?{format:options.schema??'json'}:{}),
    options:{temperature:tuning.temperature,num_ctx:context,num_predict:output},messages:conversation};
  if(retry.assignment)conversationBody.options.num_ctx='auto';
  if(retry.prepare){
    retry.capture(conversationBody,!!binding.key_id);
    throw Object.assign(Error('Rebuilt the next input for retry. No model request was sent.'),{noRetry:true,code:'RETRY_PREPARED'});
  }
  const projectId=promptProjectStore.getStore()?.id||require('./tracing.cjs').projectId();
  return require('./model-retry.cjs').run('chat',conversationBody,{projectId,role:options.role,signal:options.signal,
    localOnly:options.localOnly,testAssignment:retry.assignment,explicitRetry:retry.chosen||retry.input!==undefined,ignoreEstimate:retry.ignoreEstimate},async(body,attempt)=>{
  try{
    if(body===conversationBody&&retry.input===undefined&&/^(doc|research)\./.test(options.promptKey??'')&&!binding.key_id){
      const budgets=require('./profile-capacity.cjs');
      const cap=budgets.limits(await budgets.resolve({model},cfg()),{contextTokens:context,outputTokens:output});
      body.messages=require('./document-input.cjs').fitMessages(cap,body.messages,body.format);
    }
    if(!localBroker&&tuning.profile&&!binding.key_id&&!attempt.testAssignment&&!attempt.ignoreEstimate){
      body.options=await require('./profile-capacity.cjs').options({...tuning,contextTokens:context,outputTokens:body.options.num_predict},model,cfg(),{role:options.role,messages:body.messages,format:body.format});
    }
    const result=await localInference('chat',body,options.role,options.operationId,options.signal,{localOnly:options.localOnly,assignment:attempt.testAssignment,explicitRetry:attempt.explicitRetry,ignoreEstimate:attempt.ignoreEstimate});
    if(result.done_reason==='length')throw Object.assign(Error('The response reached its output limit. Narrow the task or increase the requested output within the verified capacity.'),{code:'MODEL_OUTPUT_LIMIT',noRetry:true,
      outputTokens:result.eval_count,contextTokens:body.options?.num_ctx});
    return decode(unwrap(result.message?.content,json));
  }finally{
    if(!options.signal?.aborted)retry.capture?.(body,!!(attempt.testAssignment??binding).key_id);
  }
  });
}
function unwrap(content,json){
  if(!json||typeof content!=='string')return content;
  const text=content.trim().replace(/^```(?:json)?\s*/i,'').replace(/\s*```$/,'');
  const start=text.indexOf('{'),end=text.lastIndexOf('}');
  return start>=0&&end>start?text.slice(start,end+1):text;
}
async function embed(texts,{truncate,expectedIdentity}={}) {
  if(expectedIdentity&&await modelIdentity()!==expectedIdentity)throw Error('Embedding model changed before inference');
  const original=cfg().embedModel;
  const result=await require('./model-retry.cjs').run('embed',{model:original,input:texts,...(truncate===undefined?{}:{truncate})},
   {projectId:promptProjectStore.getStore()?.id||require('./tracing.cjs').projectId(),localOnly:true,role:'embedding'},
   async(body,choice)=>{
    if(expectedIdentity&&body.model!==original)throw Error('Reindex with the selected embedding model before changing vector spaces.');
    return localInference('embed',body,'embedding',undefined,undefined,{explicitRetry:choice.explicitRetry,ignoreEstimate:choice.ignoreEstimate});
   });
  if(result.embeddings?.length!==texts.length) throw Error('Embedding count mismatch');
  if(expectedIdentity&&await modelIdentity()!==expectedIdentity)throw Error('Embedding model changed during inference');
  return result.embeddings;
}
async function modelIdentity(){
  const embeddingModel=cfg().embedModel;
  const r=await fetch(cfg().ollamaUrl+'/api/tags',{redirect:'error'});
  if(!r.ok)throw Error('Local embedding model inventory is unavailable');
  const qualified=embeddingModel.split('/').at(-1).includes(':')?embeddingModel:embeddingModel+':latest';
  const models=(await r.json()).models;
  const e=Array.isArray(models)&&models.find(m=>[embeddingModel,qualified].includes(m.name)&&!m.remote_model&&!m.remote_host);
  if(!e?.digest)throw Error('Local embedding model is unavailable');
  return qualified+'@'+e.digest;
}
function similarity(a,b){
  if(a.length!==b.length)throw Error('Embedding dimensions differ');
  return a.reduce((n,x,i)=>n+x*b[i],0)/(Math.hypot(...a)*Math.hypot(...b));
}
async function gateway(action,fields={}) {
  const bindings=require('./connections.cjs');
  const [url,headers]=bindings.request(bindings.local.getStore()||bindings.defaults,'workspace');
  let value;
  try {
    value=await post(url,{...fields,action},headers);
  } catch (error) {
    throw new Error('Workspace integration failed during '+action+' ('+error.message+')',{cause:error});
  }
  if(!value||value.error||value.code>=400)throw Error('Integration failed during '+action);
  return value;
}
function diagnosticMessage(error){
  const message=String(error?.message??error);
  const limit=16000;
  const suffix='\n[Message truncated at 16,000 characters]';
  return message.length<=limit?message:message.slice(0,limit-suffix.length).replace(/[\uD800-\uDBFF]$/,'')+suffix;
}
function clean(value,field,limit=12000){
  if(typeof value!=='string')throw Error('Invalid '+field);
  const text=value.trim();
  if(!text||text.length>limit)throw Error('Invalid '+field);
  return text;
}
function draft(value){
  if(!Array.isArray(value.pages)||!value.pages.length)throw Error('The model did not produce a documentation structure. Continue the conversation.');
  const outline={title:clean(value.title,'project title',160),goal:clean(value.goal,'goal'),pages:value.pages.map(p=>({title:clean(p.title,'page title',180),body:clean(p.body,'page content',30000)}))};
  if(typeof value.problem==='string')outline.problem=value.problem.slice(0,3000);
  for(const key of ['target_users','non_goals','dimensions','candidate_features']){
    if(Array.isArray(value[key]))outline[key]=value[key].slice(0,30);
  }
  if(value.constraints&&typeof value.constraints==='object'&&!Array.isArray(value.constraints))outline.constraints=value.constraints;
  if(Array.isArray(value.open_questions))outline.open_questions=value.open_questions.slice(0,30).map((q,i)=>({
    id:/^Q-\d{3,}$/.test(q.id)?q.id:'Q-'+String(i+1).padStart(3,'0'),text:clean(q.text,'question',1000),
    status:['answered','dismissed'].includes(q.status)?q.status:'open',blocking:q.blocking===true,
    answer:typeof q.answer==='string'?q.answer.slice(0,1000):null,
    evidence_ids:Array.isArray(q.evidence_ids)?q.evidence_ids.filter(id=>/^EV-\d+$/.test(id)).slice(0,10):[],
  }));
  return outline;
}
module.exports={configureSystemPrompts,get model(){return cfg().chatModel},get embeddingModel(){return cfg().embedModel},modelIdentity,post,chat,embed,similarity,gateway,diagnosticMessage,clean,draft,usingProject,configureModelBroker,localInference,selectLocalChatModel,hash:s=>crypto.createHash('sha256').update(s).digest('hex')};

module.exports.executionSettings=executionSettings;
module.exports.chatLimits=chatLimits;
module.exports.hasModelBroker=()=>!!localBroker;
module.exports.hasRetainedModelBroker=()=>localBroker?.retainedResults===true;
module.exports.configureProjectPrompts=pool=>{projectPromptPool=pool;};
module.exports.retainedInference=retainedInference;
module.exports.usingPromptActor=(actor,fn)=>promptActorStore.run(actor,fn);
module.exports.promptContext=()=>({pool:projectPromptPool,project:promptProjectStore.getStore(),actor:require('./iam/context.cjs').storage.getStore()?.context?.actorId||promptActorStore.getStore()});
