const {Agent}=require('undici');
const budgets=require('./request-budgets.cjs');

function limit(value,fallback){
  const n=value??fallback;
  if(!Number.isFinite(n)||n<=0||n>2147483647)throw Error('HTTP duration must be a positive supported timer value');
  return n;
}
const policy=require('./timeout-policy.cjs');
// Blank installation settings disable deadlines, including legacy caller budgets.
function deadline(key,callback,explicit){
 const configured=policy.get(key);
 if(configured===null)return undefined;
 const duration=explicit===undefined?configured:Math.min(explicit,configured);
 const timer=setTimeout(callback,duration);timer.unref();return timer;
}
const agents=new Map();
function transport(model){
 const suffix=model?'2':'1',connect=policy.value('workspace.http-client.connectTimeout.'+suffix),headers=policy.value('workspace.http-client.headersTimeout.'+suffix),body=policy.value('workspace.http-client.bodyTimeout.'+suffix);
 const key=JSON.stringify([model,connect,headers,body]);
 if(!agents.has(key)){
  const agent=new Agent({connectTimeout:connect}).compose(dispatch=>(options,handler)=>dispatch({...options,headersTimeout:headers,bodyTimeout:body},handler));
  for(const [oldKey,old]of agents)if(JSON.parse(oldKey)[0]===model){agents.delete(oldKey);void old.close().catch(()=>{});}
  agents.set(key,agent);
 }
 return agents.get(key);
}
// The model broker owns phase-specific inactivity deadlines. The wrapper owns
// the wall limit and cancellation; transport limits must not undercut policy.

async function fetch(url,options={}){
  const {timeoutMs,idleTimeoutMs,modelRequest,...request}=options;
  const total=limit(timeoutMs,modelRequest?budgets.model.attemptMs:120000);
  const idle=limit(idleTimeoutMs,modelRequest?120000:60000);
  const controller=new AbortController();
  const projectSignal=require('./project-control.cjs').signal(request.signal);
  const signal=projectSignal?AbortSignal.any([projectSignal,controller.signal]):controller.signal;
  signal.throwIfAborted();
  const expired=kind=>Object.assign(Error('HTTP '+kind+' deadline exceeded'),{code:kind==='idle'?'HTTP_IDLE_TIMEOUT':'HTTP_TIMEOUT'});
  let reader,idleTimer;
  const cleanup=()=>{clearTimeout(timer);clearTimeout(idleTimer);signal.removeEventListener('abort',aborted);};
  const aborted=()=>{if(reader)void reader.cancel(signal.reason).catch(()=>{});cleanup();};
  const timer=deadline('workspace.http-client.deadline.1',()=>controller.abort(expired('wall')),timeoutMs===undefined?undefined:total);
  signal.addEventListener('abort',aborted,{once:true});
  const resetIdle=()=>{clearTimeout(idleTimer);idleTimer=deadline('workspace.http-client.deadline.2',()=>controller.abort(expired('idle')),idleTimeoutMs===undefined?undefined:idle);};
  resetIdle();
  try{
    const budgeted=modelRequest||timeoutMs!==undefined||idleTimeoutMs!==undefined;
    const response=await globalThis.fetch(url,{...request,signal,dispatcher:transport(Boolean(budgeted))});
    signal.throwIfAborted();
    if(!response.body){cleanup();return response;}
    reader=response.body.getReader();
    const body=new ReadableStream({
      async pull(target){
        try{
          signal.throwIfAborted();
          const {done,value}=await reader.read();
          signal.throwIfAborted();
          if(done){cleanup();target.close();}
          else{resetIdle();target.enqueue(value);}
        }catch(error){cleanup();target.error(signal.aborted?signal.reason:error);}
      },
      async cancel(reason){controller.abort(reason);cleanup();await reader.cancel(reason);},
    });
    const wrapped=new Response(body,{status:response.status,statusText:response.statusText,headers:response.headers});
    for(const key of ['url','redirected','type'])Object.defineProperty(wrapped,key,{value:response[key]});
    return wrapped;
  }catch(error){cleanup();throw signal.aborted?signal.reason:error;}
}

module.exports={fetch};
