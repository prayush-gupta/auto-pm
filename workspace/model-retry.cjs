'use strict';
// Keep the original caller and its validation/authorization chain. There is no
// standalone inference endpoint and no background replay of a failed write.
const {randomUUID,createHash}=require('node:crypto');
const {assignment}=require('./model-bindings.cjs');
const {AsyncLocalStorage}=require('node:async_hooks');
const scope=new AsyncLocalStorage(),override=new AsyncLocalStorage();
// Prefer a caller's bounded recovery over pausing for an interactive retry.
const recovery=new AsyncLocalStorage();
const withRecovery=(codes,fn)=>recovery.run([...(recovery.getStore()??[]),...codes],fn);
// Keep display metadata outside messages, fingerprints and provider payloads.
const subjects=new AsyncLocalStorage();
function withSubject(fields,fn){
 const current=subjects.getStore()??{};
 const defined=Object.fromEntries(Object.entries(fields).filter(([,v])=>v!=null));
 return subjects.run({...current,...defined},fn);
}
function subjectFor(options,kind){
 const context=subjects.getStore()??{};
 const clean=value=>typeof value==='string'?value.replace(/[\u0000-\u001f]/g,' ').trim().slice(0,160):'';
 const identity=options.identity??{};
 const task=clean(context.task)||clean(options.promptKey)||clean(identity.kind)||clean(identity.stepKey)||clean(options.role)||kind;
 const work=context.workPackage??options.workPackage;
 return {task,artifact:clean(context.artifact),section:clean(context.section),
  workPackage:typeof work==='number'?String(work):clean(work)};
}
const withScope=(project,fn)=>scope.run(project,fn);
const withAttempt=(project,attempt,fn)=>override.run({project,attempt},fn);
function takeAttempt(project){
  const state=override.getStore();
  if(!state||state.project!==project)return;
  const attempt=state.attempt;
  state.attempt=null;
  return attempt;
}
const observed=new Map(),pending=new Map(),offered=new WeakSet();
// Only fingerprints and token budget metadata survive a failed call. A later workflow retry must supply
// the exact same project, role and input before the menu can intercept it.
const failures=new Map();
function fingerprint(project,kind,body,role){
  return createHash('sha256').update(JSON.stringify([project,kind,role,body.model,body.messages,body.system,body.prompt,body.input,body.format])).digest('hex');
}
const reject=message=>Object.assign(Error(message),{status:409,noRetry:true});
function observe(project){
  const now=Date.now();
  for(const [key,until] of observed)if(until<=now)observed.delete(key);
  observed.set(project,now+12000);
  return [...pending.values()].filter(row=>row.project===project).map(row=>row.view);
}
function choice(settings,request){
  let selected;
  if(request.source==='local'&&typeof request.model==='string'&&request.model.trim()&&request.model.length<=512)
    selected={model:request.model,key_id:null};
  else if(request.source==='default'&&settings?.modelDefaults?.chatKeyId)
    selected={model:settings.modelDefaults.chat,key_id:settings.modelDefaults.chatKeyId};
  else if(request.source==='agent'&&typeof request.role==='string'&&Object.hasOwn(settings?.agentModels??{},request.role))
    selected=assignment(settings.agentModels[request.role]);
  if(!selected?.model||selected.model!==request.model)throw reject('Select an available model again.');
  return selected;
}
function decide(project,settings,request){
  const item=pending.get(request.id);
  if(!item||item.project!==project||item.view.expires<=Date.now())throw reject('This call is no longer waiting for a retry.');
  const {mode,input}=request;
  if(!['cancel','same','model','ignore','edit'].includes(mode))throw reject('Select a retry option.');
  if(mode==='edit'&&(typeof input!=='string'||!input.trim()||input.length>1000000))throw reject('Enter a nonempty prompt up to 1,000,000 characters.');
  if(mode==='edit'&&request.switchModel===true&&(item.view.directRunner||item.view.fixedItems))throw reject('This request needs the original model.');
  const selected=mode==='model'||mode==='edit'&&request.switchModel===true?choice(settings,request):undefined;
  if(item.view.localOnly&&selected?.key_id)throw reject('This call requires a local model.');
  item.finish(mode==='cancel'?null:{mode,input,selected});
}
function wait(project,view,signal,source){
  return new Promise(resolve=>{
    const abort=()=>finish(null);
    let timer=setTimeout(abort,Math.max(0,view.expires-Date.now()));
    const maxExpiry=Math.min(Date.now()+600000,source.options.dispatchBy??Infinity);
    function allowReview(){
      if(maxExpiry<=view.expires)return;
      clearTimeout(timer);
      view.expires=maxExpiry;
      timer=setTimeout(abort,Math.max(0,maxExpiry-Date.now()));
      timer.unref();
    }
    timer.unref();
    function finish(value){
      clearTimeout(timer);
      signal?.removeEventListener('abort',abort);
      pending.delete(view.id);
      resolve(value);
    }
    pending.set(view.id,{project,view,finish,source,allowReview});
    signal?.addEventListener('abort',abort,{once:true});
    if(signal?.aborted)abort();
  });
}
// Review a rebuilt request using the same project-scoped dialog and authorization
// as a failed dispatch. No prompt or provider override is stored on the operation.
const reviewRequest=Symbol('reviewRequest');
async function reviewChat(project,body,options,reason,pinned){
 body=require('./research-prompt.cjs').request(body,options.role,require('./document-input.cjs').enabled());
 if(!project||!watching(project))throw reject('Open the project and choose Retry with options again. No model request was sent.');
 const signal=require('./project-control.cjs').signal(options.signal);
 signal?.throwIfAborted();
 const view={id:randomUUID(),subject:subjectFor(options,'chat'),role:options.role,model:body.model,
  pinned:!!pinned,input:body.messages.at(-1).content,failure:reason,expires:Date.now()+90000};
 const answer=await wait(project,view,signal,{body,options,kind:'chat'});
 signal?.throwIfAborted();
 if(!answer)throw reject('Retry cancelled or expired. No model request was sent.');
 if(answer.selected&&!answer.selected.key_id)await require('./agent-models.cjs').requireInstalledModel(answer.selected.model,require('./runtime.cjs').current(),undefined,undefined,signal);
 return {chosen:true,assignment:answer.selected,ignoreEstimate:answer.mode==='ignore',
  input:answer.mode==='edit'?answer.input:view.input};
}
async function run(kind,body,options,invoke){
  const budgets=require('./retry-budget.cjs');
  const dispatch=(request,opts)=>require('./inference-orchestrator.cjs').dispatch(kind,request,opts,(next,settings)=>budgets.track(()=>invoke(next,settings)));
  const project=options.identity?.projectId||options.projectId||scope.getStore();
  if(!project||options.identity?.replayOnly||!['chat','generate','embed'].includes(kind))return dispatch(body,options);
  const key=()=>fingerprint(project,kind,body,options.role);
  const prior=failures.size?failures.get(key()):null;
  const repeated=prior&&!recovery.getStore()?.includes(prior.code)&&prior.until>Date.now()&&observed.get(project)>Date.now()&&!options.ignoreEstimate&&!options.explicitRetry;
  try{
    if(repeated)throw Object.assign(Error('The previous call failed. Choose how to retry.'),{code:prior.code,noRetry:true});
    const result=await dispatch(body,options);
    if(prior)failures.delete(key());
    return result;
  }
  catch(error){
    if(recovery.getStore()?.includes(error.code)||offered.has(error)||options.signal?.aborted||
       !['PROMPT_CONTEXT_LIMIT','MODEL_OUTPUT_LIMIT','MODEL_CAPACITY_UNKNOWN','PROVIDER_CONTEXT_LIMIT',
         'CLOSED_PROVIDER_ERROR','MODEL_MISSING','MODEL_NOT_INSTALLED','OLLAMA_ERROR','INVALID_MODEL_JSON','OLLAMA_TOKEN_REPEAT',
         'EMPTY_MODEL_RESPONSE','PROFILE_INPUT_TOO_LARGE','CONTEXT_LENGTH_EXCEEDED','MODEL_INPUT_LIMIT',
         'MODEL_CAPACITY_INVALID','MODEL_UNAVAILABLE'].includes(error.code))throw error;
    if(failures.size>=512)failures.delete(failures.keys().next().value);
    const id=key();
    const snapshot=kind==='embed'?null:budgets.snapshot(error)??(repeated?budgets.replay(prior.profile,body,options.role):undefined);
    failures.set(id,{code:error.code,until:Date.now()+3600000,profile:budgets.profile(snapshot)??prior?.profile});
    if(!(observed.get(project)>Date.now())||options.explicitRetry)throw error;
    const i=body.messages?.findLastIndex(m=>m.role==='user')??-1;
    const field=kind==='embed'?'input':'prompt';
    const prepared=kind==='embed'||snapshot?.input!==undefined?body:require('./research-prompt.cjs').request(body,options.role,options.summarizeContext??require('./document-input.cjs').enabled());
    const value=snapshot?.input??(i>=0?prepared.messages[i].content:prepared[field]);
    if(typeof value!=='string'&&!Array.isArray(value))throw error;
    offered.add(error);
    const signal=require('./project-control.cjs').signal(options.signal);
    const view={...snapshot,id:randomUUID(),subject:subjectFor(options,kind),role:options.role||kind,model:body.model,
      pinned:!!((options.modelBinding&&!options.localOnly)||body._modelBinding||options.expectedLocalBinding),
      fixedItems:kind==='embed'&&Array.isArray(value),localOnly:kind==='embed'||!!options.localOnly,
      input:typeof value==='string'?value:JSON.stringify(value),failure:String(error.message).slice(0,1500),
      expires:Math.min(Date.now()+90000,options.dispatchBy??Infinity)};
    if(options.directRunner){view.directRunner=true;view.runnerBudget=options.runnerBudget;}
    const answer=await wait(project,view,signal,{body,options,kind});
    if(!answer)throw error;
    signal?.throwIfAborted();
    const next={...body},opts={...options,explicitRetry:true,ignoreEstimate:answer.mode==='ignore'};
    if(opts.identity&&!repeated)opts.identity={...opts.identity,attempt:opts.identity.attempt+1};
    if(answer.selected){
      const {model,key_id}=answer.selected;
      if(!key_id)await (options.verifyLocal?options.verifyLocal(model,signal):require('./agent-models.cjs').requireInstalledModel(model,require('./runtime.cjs').current()));
      next.model=model;
      opts.replacement=answer.selected;
      if(kind!=='embed')next.options={...body.options,num_ctx:'auto'};
      opts.testAssignment=answer.selected;
    }
    if(answer.mode==='edit'){
      opts.edited=true;
      const edited=Array.isArray(value)?JSON.parse(answer.input):answer.input;
      if(Array.isArray(value)&&(!Array.isArray(edited)||edited.length!==value.length||edited.some(s=>typeof s!=='string')))
        throw reject('Keep one text input for each original item.');
      if(i>=0)next.messages=body.messages.map((m,j)=>i===j?{...m,content:edited}:m);
      else next[field]=edited;
    }
    try{
      const result=await dispatch(next,opts);
      failures.delete(id);
      return result;
    }
    catch(nextError){if(nextError instanceof Error)offered.add(nextError);throw nextError;}
  }
}
async function estimate(project,pool,request,broker){
  const item=pending.get(request.id);
  let view,source;
  if(item&&item.project===project&&item.view.expires>Date.now()){
    ({view,source}=item);
    if(request.mode==='summary'&&request.action==='generate')item.allowReview();
  }else if(pool&&typeof request.id==='string'){
    const {rows:[row]}=await pool.query("SELECT content->'documentation' AS docs,content->'settings' AS settings FROM pm_workspace.features WHERE id=$1",[project]);
    const found=Object.entries(row?.docs?.retryCalls??{}).find(([,v])=>v?.id===request.id);
    if(found)view={...found[1],summarizeContext:row.settings?.summarizeContext,failure:row.docs.failures?.[found[0]]};
  }
  if(!view)throw reject('This input is no longer available.');
  let selected;
  if(request.source){
    const settings=pool?(await pool.query("SELECT content->'settings' AS settings FROM pm_workspace.features WHERE id=$1",[project])).rows[0]?.settings:{};
    selected=choice(settings,request);
    if(view.localOnly&&selected.key_id)throw reject('This call requires a local model.');
    if(!selected.key_id){
      const verify=source?.options?.verifyLocal;
      if(verify)await verify(selected.model,source.options.signal);
      else await require('./agent-models.cjs').requireInstalledModel(selected.model,require('./runtime.cjs').current());
    }
  }
  if(request.mode==="summary")return require("./project-control.cjs").run(project,()=>require("./context-summary.cjs").handle({project,pool,view,selected,request,broker}));
  return require('./retry-budget.cjs').measure({project,pool,view,source,request,selected});
}
async function handle({project,pool,method,body,reply,broker}){
  if(method==='POST'&&["estimate","summary"].includes(body?.mode))return reply(200,await estimate(project,pool,body,broker));
  const {rows:[feature]}=await pool.query("SELECT content->'settings' AS settings FROM pm_workspace.features WHERE id=$1",[project]);
  if(!feature)return reply(404,{error:'Feature unavailable.'});
  if(method==='GET')return reply(200,{calls:observe(project)});
  if(method!=='POST')return reply(405,{error:'POST required.'});
  decide(project,feature.settings,body);
  return reply(200,{ok:true});
}
async function runnerDecision(projectId,{model,prompt,role,budget,work_package_id},verifyLocal){
  const failure=Object.assign(Error('Direct Runner could not complete this model request.'),{code:'PROMPT_CONTEXT_LIMIT'});
  try{
    return await run('generate',{model,prompt},{projectId,role,workPackage:work_package_id,localOnly:true,verifyLocal,directRunner:true,runnerBudget:budget},(next,opts)=>{
      if(!opts.explicitRetry)throw failure;
      if(opts.replacement)return {mode:'model',model:next.model};
      if(opts.ignoreEstimate)return {mode:'ignore'};
      if(opts.edited)return {mode:'edit',input:next.prompt};
      return {mode:'same'};
    });
  }catch(error){
    if(error===failure||error.code==='PROMPT_CONTEXT_LIMIT')return {mode:'cancel'};
    throw error;
  }
}
const watching=project=>observed.get(project)>Date.now();
module.exports={reviewRequest,reviewChat,withSubject,subjectFor,withRecovery,estimate,watching,runnerDecision,observe,decide,run,choice,withScope,withAttempt,takeAttempt,handle};
