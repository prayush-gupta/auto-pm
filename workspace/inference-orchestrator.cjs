'use strict';
const {setTimeout:delay}=require('node:timers/promises');
const policy=require('./model-capacity-defaults.json').orchestration;
const digest=value=>require('./project-prompts/catalog.cjs').hash(value);
const buffer=cap=>Math.max(0,Math.min(policy.maxBuffer,Math.ceil(cap.contextTokens*policy.bufferFraction),
 Math.floor((cap.contextTokens-cap.outputTokens-cap.marginTokens)/10)));
const target=cap=>cap.contextTokens-cap.outputTokens-cap.marginTokens-buffer(cap);
const overflow=['PROMPT_CONTEXT_LIMIT','MODEL_OUTPUT_LIMIT','PROFILE_INPUT_TOO_LARGE','PROVIDER_CONTEXT_LIMIT','CONTEXT_LENGTH_EXCEEDED','MODEL_INPUT_LIMIT'];
// Only known capacity failures can be recovered by generating smaller units.
// In particular a broker reconciliation or ambiguous delivery is not a split.
function canSplit(error){
 if(error?.disposition&&error.disposition!=='not_dispatched')return false;
 if(error?.providerError)return false;
 return ['PLANNING_CONTEXT_LIMIT','PLANNING_OUTPUT_LIMIT','PROMPT_CONTEXT_LIMIT','PROFILE_INPUT_TOO_LARGE','MODEL_INPUT_LIMIT','MODEL_OUTPUT_LIMIT'].includes(error?.code);
}

// Only transform a serialized copy. A provider template token count remains
// authoritative. Never split tools, executable inputs or vectors as prose.
function fit(cap,body,enabled,measure){
 if(enabled===false)return body;
 const input=require('./document-input.cjs');
 const count=measure??(value=>require('./profile-capacity.cjs').estimate(value,cap));
 let best=body,size=count(body);
 for(let pass=0;pass<policy.maxFitPasses&&size>target(cap);pass++){
  const candidate=input.autoFit(cap,best,enabled,count);
  if(candidate===best)break;
  const tokens=count(candidate);
  if(tokens>=size)break;
  best=candidate;size=tokens;
 }
 return best;
}
function reply(budget,tokens,role){
 const {contextTokens,marginTokens,outputTokens}=budget;
 if(!['research','webResearch','writer','reviewer'].includes(role))return outputTokens;
 const available=contextTokens-marginTokens-tokens;
 if(available<policy.minimumReply||available>=outputTokens)return outputTokens;
 return Math.max(policy.minimumReply,available-buffer(budget));
}

// A retry must be known to precede provider dispatch. Never replay a
// partially delivered response, an uncertain write or an explicit override.
async function dispatch(kind,body,options,invoke){
 for(let attempt=0;;attempt++){
  options.signal?.throwIfAborted();
  try{return await invoke(body,options);}
  catch(error){
   const wait=policy.retryDelayMs*2**attempt;
   if(attempt>=policy.maxPreDispatchRetries||options.explicitRetry||options.identity||options.operationId||
     options.ignoreEstimate||error.noRetry||error.providerError||error.disposition!=='not_dispatched'||
     !['ECONNREFUSED','EAI_AGAIN','MODEL_UNAVAILABLE','LANE_BUSY'].includes(error.code)||
     Date.now()+wait>=(options.dispatchBy??Infinity))throw error;
   await delay(wait,undefined,{signal:options.signal});
  }
 }
}

// Durable, run-scoped results are revalidated on read. Storage and authority
// are owned by the caller so no mutable shared cache crosses projects.
async function checkpoint({store,identity,execute,valid,save}){
 const key=digest(identity);
 const prior=store[key];
 if(prior&&prior.hash===digest(prior.value)&&valid(prior.value))return structuredClone(prior.value);
 const result=await execute();
 if(!valid(result))return result;
 store[key]={hash:digest(result),value:structuredClone(result)};
 try{await save(key);}catch(error){delete store[key];throw error;}
 return result;
}

function partition(rows){
 const mid=Math.ceil(rows.length/2);
 return [rows.slice(0,mid),rows.slice(mid)];
}
module.exports={policy,overflow,buffer,target,fit,reply,dispatch,checkpoint,partition,canSplit};
