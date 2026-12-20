'use strict';

// A scheduler tick is not a running operation. Only count authenticated,
// validated claims, without retaining tokens, project IDs or request bodies.
function create(now=Date.now){
 const started=now();
 let last=null,total=0,idle=0,claimed=0,failed=0;
 function record(outcome){
  const at=now();
  total++;
  if(outcome==='idle')idle++;
  else if(outcome==='claimed')claimed++;
  else failed++;
  const changed=last?.outcome!==outcome;
  last={at,outcome};
  if(changed||total%20===0)console.info('Lifecycle poll',JSON.stringify({outcome,total,idle,claimed,failed}));
 }
 async function poll(fn){
  try{
   const result=await fn();
   record(!result||result.skip?'idle':'claimed');
   return result;
  }catch(error){record('failed');throw error;}
 }
 function status(){
  const age=Math.max(0,now()-(last?.at??started));
  const stale=age>60000;
  const state=stale?'stale':last?.outcome??'starting';
  const ok=state==='starting'?null:['idle','claimed'].includes(state);
  const detail=(stale?'No authenticated poll completed in the last minute. ':!last?'Waiting for the first authenticated poll. ':
   state==='idle'?'Queue checked. No eligible work. ':state==='claimed'?'Work claimed. Check the operation for completion. ':'Queue check failed. ')+
   (last?'Last poll '+new Date(last.at).toISOString()+'. ':'')+
   'Since startup: '+idle+' idle, '+claimed+' claimed, '+failed+' failed.';
  return {name:'lifecyclePoll',ok,state,detail,total,idle,claimed,failed,lastPollAt:last?.at??null};
 }
 return {poll,status};
}
module.exports={create,monitor:create()};
