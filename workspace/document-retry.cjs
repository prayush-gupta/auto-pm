'use strict';
const {AsyncLocalStorage}=require('node:async_hooks');
const {randomUUID,createHash}=require('node:crypto');
const scope=new AsyncLocalStorage();
const invalid=message=>Object.assign(Error(message),{noRetry:true,status:409});

function forArtifact(project,key,request,generate,selectedOnly=false){
  const run=project.content.documentation;
  const saved=run.retryCalls?.[key];
  const previous=saved&&{...saved,input:require('./context-purpose.cjs').retryInput(saved,key,project.content.settings)};
  const prepare=request?.mode==='prepare'&&!previous&&!!run.failures?.[key];
  let assignment;
  if(request&&!prepare){
    if(!previous||request.id!==previous.id||!['model','ignore','edit'].includes(request.mode))
      throw invalid('This retry has expired. Reload the failed artifact.');
    if(request.mode==='edit'&&(typeof request.input!=='string'||!request.input.trim()||request.input.length>1000000))
      throw invalid('Enter a nonempty input of at most 1,000,000 characters.');
    if(request.mode==='model'||request.mode==='edit'&&request.switchModel===true)assignment=require('./model-retry.cjs').choice(project.content.settings,request);
  }
  const state={run,key,request:prepare?null:request,prepare,previous,assignment,selectedOnly,counts:new Map()};
  return require('./model-retry.cjs').withSubject({artifact:key},()=>scope.run(state,async()=>{
    try{return await require('./retry-budget.cjs').track(generate);}
    catch(error){
      if(state.last){
        try{state.last.budget=await state.budget();}catch{ /* Preserve the original failure. */ }
        const snapshot=require('./retry-budget.cjs').snapshot(error);
        if(snapshot)state.last={...state.last,...snapshot,originalInput:state.last.input};
        (run.retryCalls??={})[key]=state.last;
      }
      throw error;
    }
  }));
}

// Match a single step even when a draft is followed by review or revision.
function step(options,system){
  const state=scope.getStore();
  if(!state)return {};
  require('./retry-budget.cjs').beginStep();
  const {request,previous,run,key,counts}=state;
  const stage=JSON.stringify([options.role,options.promptKey]);
  const signature=createHash('sha256').update(JSON.stringify([stage,system,options.schema])).digest('hex');
  const index=counts.get(stage)??0;
  counts.set(stage,index+1);
  const selected=request&&previous.stage===stage&&previous.index===index;
  // A release can change the protected system message or schema. Always use
  // the current contract and regenerate stale input unless explicitly edited.
  const changed=selected&&previous.signature!==signature;
  if(selected)state.request=null;
  return {
    prepare:state.prepare,
    chosen:!!selected||state.selectedOnly&&previous?.signature===signature&&previous.index===index,
    assignment:selected?state.assignment:undefined,
    ignoreEstimate:selected&&!changed&&request.mode==='ignore',
    input:selected&&(!changed||request.mode==='edit')?(request.mode==='edit'?request.input:request.mode==='model'?(previous.originalInput??previous.input):previous.input):undefined,
    capture(body,closed=false){
      const user=body.messages.at(-1);
      if(user?.role!=='user'||typeof user.content!=='string')return;
      state.budget=()=>require('./retry-budget.cjs').capture(body,require('./runtime.cjs').current(),closed);
      state.last={id:randomUUID(),subject:require('./model-retry.cjs').subjectFor(options,'chat'),stage,signature,index,role:options.role,model:body.model,input:user.content};
    }
  };
}
// Split an edited review from the same input that the selected call will use.
function reviewInput(){
 const state=scope.getStore(),stage=JSON.stringify(['reviewer','doc.review']);
 if(state?.request?.mode==='edit'&&state.previous?.stage===stage&&state.previous.index===(state.counts.get(stage)??0))
  return state.request.input;
}
module.exports={forArtifact,step,reviewInput,active:()=>!!scope.getStore(),overriding:()=>!!(scope.getStore()?.request||scope.getStore()?.prepare)};
