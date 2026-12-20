'use strict';
const capacity=require('./profile-capacity.cjs');
const tokenizer=require('./local-tokenizer.cjs');
const attempts=new (require('node:async_hooks').AsyncLocalStorage)();
const failures=new WeakMap();
const profiles=new WeakMap();
const digest=text=>require('node:crypto').createHash('sha256').update(text).digest('hex');
// Recreate a repeated failure only when the caller supplied the same input
// and fitting reproduces the exact failed bytes. Retain no prompt text.
function replay(profile,body,role){
 if(!profile)return;
 const {budget,hash,counter}=profile;
 const cap={...budget,[tokenizer.counter]:counter};
 const cleaned=require('./research-prompt.cjs').request(body,role);
 const result=require('./inference-orchestrator.cjs').fit(cap,cleaned,true);
 const input=result.messages?.findLast(m=>m.role==='user')?.content??result.prompt;
 if(typeof input==='string'&&digest(input)===hash)return {input,budget,prepared:true};
}
function record(body,cap,total){
 const attempt=attempts.getStore();
 if(!attempt)return;
 const user=body.messages?.findLast(m=>m.role==='user');
 const input=user?user.content:body.prompt;
 if(typeof input!=='string')return;
 const count=cap[tokenizer.counter]??tokenizer.portable;
 const fixedTokens=total?Math.max(0,total-count(input)):fixed(body,cap);
 attempt.snapshot={input,budget:{fixedTokens,contextTokens:cap.contextTokens,outputTokens:cap.outputTokens,marginTokens:cap.marginTokens},prepared:true};
 profiles.set(attempt.snapshot,{budget:attempt.snapshot.budget,hash:digest(input),counter:cap[tokenizer.counter]});
}
function beginStep(){
 const state=attempts.getStore();
 if(state)delete state.snapshot;
}
async function track(fn){
 const parent=attempts.getStore(),state={};
 try{
  const result=await attempts.run(state,fn);
  // Output validation happens after the broker returns. Keep the last
  // admitted input within this artifact's asynchronous execution only.
  if(parent&&state.snapshot)parent.snapshot=state.snapshot;
  return result;
 }
 catch(error){
  if(error instanceof Error&&state.snapshot&&!failures.has(error))failures.set(error,state.snapshot);
  throw error;
 }
}

// The editable message is counted separately so no protected text or schema
// needs to be persisted with a failed artifact or returned to the editor.
function fixed(body,cap){
 const i=body.messages?.findLastIndex(m=>m.role==='user')??-1;
 const blank=i<0?{...body,prompt:''}:{...body,messages:body.messages.map((m,j)=>j===i?{...m,content:''}:m)};
 return capacity.estimate(blank,cap);
}
async function capture(body,settings,closed){
 const cap=closed?undefined:await capacity.resolve({model:body.model},settings).catch(()=>undefined);
 return {fixedTokens:fixed(body,cap),contextTokens:body.options?.num_ctx,outputTokens:body.options?.num_predict};
}
function reported(failure){
 const match=/Required input \([^)]+\) (\d+) tokens, plus (\d+) for output and (\d+) for margin, above the (\d+)-token effective context/.exec(failure);
 if(match)return {inputTokens:+match[1],outputTokens:+match[2],marginTokens:+match[3],contextTokens:+match[4]};
}
// Estimate the same binary section cuts as the review worker. Bound preview
// work and never dispatch a model or change the submitted prompt here.
function reviewPlan(input,budget,count,overhead){
 const {reviewSlices,reviewSuffix}=require('./document-batches.cjs');
 const slices=reviewSlices(input);
 if(!slices||slices.parts.length>32||input.length>160000)return;
 const extra=count(reviewSuffix)+64;
 let requests=0,peak=0,checks=0;
 function fits(rows,offset){
  if(++checks>32)return false;
  if(rows.length!==slices.parts.length){
   const tokens=count(slices.excerpt(rows,offset))+overhead+extra;
   try{
    const reply=capacity.fitReply(budget,{},'reviewer',tokens);
    peak=Math.max(peak,tokens+reply.outputTokens+reply.marginTokens);
    requests++;
    return true;
   }catch(error){if(error.code!=='PROMPT_CONTEXT_LIMIT')throw error;}
  }
  if(rows.length<2)return false;
  const [first,second]=require('./inference-orchestrator.cjs').partition(rows);
  return fits(first,offset)&&fits(second,offset+first.length);
 }
 if(fits(slices.parts,0))return {requests,peak};
}
async function measure({project,pool,view,source,request,selected}){
 const {input,paths=[],prefixLength=0}=request;
 if(typeof input!=='string'||input.length>1000000||!Number.isSafeInteger(prefixLength)||prefixLength<0||prefixLength>input.length||
    !Array.isArray(paths)||paths.length>1000||paths.some(path=>!Array.isArray(path)||!path.length||path.length>64||path.some(i=>!Number.isSafeInteger(i)||i<0)))
  throw Object.assign(Error('Invalid token preview.'),{status:400});
 const settings=require('./runtime.cjs').current();
 const {body,options={},kind}=source??{};
 const model=selected?.model??view.model;
 let cap,budget,overhead=0;
 const prior=reported(view.failure);
 try{
  const binding=view.localOnly?{model}:await require('./model-bindings.cjs').resolve(pool,settings,project,view.role,
   {model,testAssignment:selected??options.testAssignment,frozen:selected?undefined:body?._modelBinding});
  if(binding.model!==model)throw Error('Model changed');
  cap=await capacity.resolve(binding,options.budgetSettings??settings);
  if(kind==='embed')budget={contextTokens:cap.contextTokens,outputTokens:0,marginTokens:0};
  else if(body){
   const preview=selected?{...body,model,options:{...body.options,num_ctx:'auto'}}:body;
   budget=capacity.prepare(cap,preview,{role:view.role,ignoreEstimate:true,taskLimits:await options.taskLimits?.()}).budget;
  }else if(view.budget||prior){
   const {contextTokens,outputTokens}=view.budget??prior;
   budget=capacity.limits(cap,{contextTokens:selected?'auto':contextTokens,outputTokens});
  }else budget=capacity.limits(cap);
 }catch{ /* Keep the original diagnostic when discovery is unavailable. */ }
 const count=cap?.[tokenizer.counter]??tokenizer.portable;
 if(request.fitValues!==undefined){
  const values=request.fitValues;
  if(!Array.isArray(values)||values.length>5000||values.some(v=>typeof v!=='string')||
     values.reduce((n,v)=>n+v.length,0)>1000000)throw Object.assign(Error('Invalid summary fields.'),{status:400});
  return {fitSizes:values.map(v=>count(v))};
 }
 if(kind!=='embed'){
  if(!selected&&view.prepared&&view.budget)overhead=view.budget.fixedTokens;
  else if(body)overhead=fixed(body,cap);
  else if(view.budget)overhead=view.budget.fixedTokens;
  else if(prior)overhead=Math.max(0,prior.inputTokens-count(view.input));
 }
 if(!selected)budget??=prior;
 const batch=kind==='embed'&&view.fixedItems;
 let root;
 if(batch||paths.length){
  try{root=JSON.parse(input.slice(prefixLength));}
  catch{throw Object.assign(Error('Invalid JSON preview.'),{status:400});}
 }
 if(batch&&(!Array.isArray(root)||root.some(item=>typeof item!=='string')))
  throw Object.assign(Error('Expected a list of text inputs.'),{status:400});
 const inputTokens=batch?root.reduce((max,item)=>Math.max(max,count(item)),0):count(input)+overhead;
 // Older failures stored the uncompressed message only. Reconstruct once
 // and offer it only when the original tokenizer reproduces the exact failure.
 if(request.initialPreview&&!view.prepared&&!selected&&prior&&cap&&view.budget&&
    inputTokens>prior.inputTokens&&view.input===input&&view.summarizeContext!==false){
  const measure=b=>count(b.prompt)+overhead;
  const fitted=require('./document-input.cjs').autoFit({...cap,...prior},{prompt:input},true,measure,true);
  if(measure(fitted)===prior.inputTokens)return {preparedInput:fitted.prompt};
 }
 if(request.initialPreview&&!prior&&!selected&&!view.prepared&&view.budget&&budget&&
    input===view.input&&view.summarizeContext!==false&&inputTokens+budget.outputTokens+budget.marginTokens>budget.contextTokens){
  const fitted=require('./inference-orchestrator.cjs').fit({...cap,...budget},{prompt:input},true,b=>count(b.prompt)+overhead);
  if(fitted.prompt!==input)return {preparedInput:fitted.prompt};
 }
 const split=!selected&&view.stage===JSON.stringify(['reviewer','doc.review'])&&view.budget&&budget&&cap&&
  inputTokens+budget.outputTokens+budget.marginTokens>budget.contextTokens&&
  inputTokens+Math.min(1024,budget.outputTokens)+budget.marginTokens>budget.contextTokens?
  reviewPlan(input,budget,count,overhead):undefined;
 if(request.autoPreview&&split)return {split};
 if(request.autoPreview&&budget&&cap&&kind!=='embed'&&view.summarizeContext!==false){
  const measure=b=>count(b.prompt)+overhead;
  const fitted=require('./inference-orchestrator.cjs').fit({...cap,...budget},{prompt:input},true,measure);
  const tokens=measure(fitted);
  if(fitted.prompt!==input&&tokens<inputTokens){
   return {fittedInput:fitted.prompt,remaining:Math.max(0,tokens+budget.outputTokens+budget.marginTokens-budget.contextTokens)};
  }
  return {remaining:Math.max(0,tokens+budget.outputTokens+budget.marginTokens-budget.contextTokens)};
 }
 // Use the same variable reply ceiling as admission for document roles.
 if(budget&&view.summarizeContext!==false&&kind!=='embed'&&inputTokens+budget.outputTokens+budget.marginTokens>budget.contextTokens){
  try{budget=capacity.fitReply(budget,{prompt:input},view.role,inputTokens);}
  catch(error){if(error.code!=='PROMPT_CONTEXT_LIMIT')throw error;}
 }
 const sections=[];
 if(paths.length){
  const keys=new WeakMap();
  let remaining=4000000;
  for(const path of paths){
   let child=root,key,parent;
   for(const index of path){
    parent=child;
    if(!parent||typeof parent!=='object'){child=undefined;break;}
    if(!keys.has(parent))keys.set(parent,Object.keys(parent));
    key=keys.get(parent)[index];
    child=key===undefined?undefined:parent[key];
   }
   if(child===undefined||remaining<=0){sections.push(null);continue;}
   const part=(Array.isArray(parent)?'':JSON.stringify(key)+':')+JSON.stringify(child);
   remaining-=part.length;
   sections.push(count(part));
  }
 }
 return {model,sections,inputTokens,...(split?{split}:{}),contextTokens:budget?.contextTokens,outputTokens:budget?.outputTokens,
  marginTokens:budget?.marginTokens,estimation:capacity.inputBudget(cap,{prompt:''}).estimation};
}
module.exports={capture,measure,record,track,beginStep,replay,profile:s=>profiles.get(s),snapshot:error=>failures.get(error)};
