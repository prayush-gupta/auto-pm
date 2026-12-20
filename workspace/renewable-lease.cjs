'use strict';
// Lease expiry detects a dead owner; it is never the wall budget for live work.
async function acquire({key,renew,signal=require('./project-control.cjs').signal()}){
 const duration=require('./timeout-policy.cjs').get(key);
 if(!Number.isSafeInteger(duration)||duration<=0)throw Error('A finite ownership lease is required: '+key);
 const controller=new AbortController(),combined=signal?AbortSignal.any([signal,controller.signal]):controller.signal;
 let pending,expiry,validUntil=Date.now()+duration,stopped=false;
 const lost=()=>Object.assign(Error('Work ownership expired or changed; stale output was discarded.'),{code:'WORK_LEASE_LOST',status:409});
 async function heartbeat(){
  combined.throwIfAborted();let timer,abort;
  try{
   const fence=new Promise((_,reject)=>{
    timer=setTimeout(()=>reject(lost()),Math.max(1,validUntil-Date.now()));timer.unref();
    abort=()=>reject(combined.reason);combined.addEventListener('abort',abort,{once:true});
   });
   if(!await Promise.race([Promise.resolve().then(renew),fence]))throw lost();
   combined.throwIfAborted();validUntil=Date.now()+duration;
   clearTimeout(expiry);expiry=setTimeout(()=>controller.abort(lost()),duration);expiry.unref();
  }finally{clearTimeout(timer);combined.removeEventListener('abort',abort);}
 }
 await heartbeat();
 const timer=setInterval(()=>{
  if(stopped||pending||combined.aborted)return;
  pending=heartbeat().catch(error=>controller.abort(error)).finally(()=>{pending=null;});
 },Math.max(1,Math.min(10000,Math.floor(duration/3))));timer.unref();
 async function run(fn){
  combined.throwIfAborted();let abort;
  const cancelled=new Promise((_,reject)=>{abort=()=>reject(combined.reason);combined.addEventListener('abort',abort,{once:true});});
  try{return await Promise.race([require('./project-control.cjs').withSignal(combined,fn),cancelled]);}
  finally{combined.removeEventListener('abort',abort);}
 }
 return {signal:combined,check:()=>combined.throwIfAborted(),run,
  async stop(){stopped=true;clearInterval(timer);if(pending)await pending;clearTimeout(expiry);}};
}
module.exports={acquire};
