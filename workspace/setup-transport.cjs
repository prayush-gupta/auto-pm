'use strict';
const {Agent}=require('undici');
const {setTimeout:pause}=require('node:timers/promises');

// Node fetch supplies its own header/body limits even with an Agent.
const dispatcher=new Agent({connectTimeout:0}).compose(dispatch=>(options,handler)=>
 dispatch({...options,headersTimeout:0,bodyTimeout:0},handler));
const send=(url,options={})=>fetch(url,{...options,redirect:'error',dispatcher});
function transient(error){
 const code=error.cause?.code||error.code;
 return error.retryable===true||['EAI_AGAIN','ENOTFOUND','ECONNREFUSED','ECONNRESET','EPIPE','ETIMEDOUT',
  'ENETUNREACH','EHOSTUNREACH','UND_ERR_SOCKET','UND_ERR_CONNECT_TIMEOUT'].includes(code);
}
async function retry(run,signal,wait=pause){
 let interval=1000;
 for(;;){
  signal?.throwIfAborted();
  try{return await run();}
  catch(error){
   signal?.throwIfAborted();
   if(!transient(error))throw error;
   await wait(interval,undefined,{signal});
   interval=Math.min(interval*2,15000);
  }
 }
}
module.exports={send,retry,transient};
