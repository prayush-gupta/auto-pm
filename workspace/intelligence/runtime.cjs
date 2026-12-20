'use strict';
const fs=require('node:fs');
function createRuntime({pool,refreshProvider,executionAuthority,env=process.env}){
 if(env.AUTO_PM_INTELLIGENCE!=='1')return null;
 // This runtime is called only after the existing managed IAM deployment gates.
 const readBindings=()=>{if(!env.AUTO_PM_INTELLIGENCE_BINDINGS_FILE)return {};const parsed=JSON.parse(fs.readFileSync(env.AUTO_PM_INTELLIGENCE_BINDINGS_FILE,'utf8'));if(!parsed||typeof parsed!=='object'||Array.isArray(parsed))throw Error('Source bindings unavailable');return parsed;};
 readBindings();
 const adapter=require('../iam/ollama.cjs').createOllama({baseUrl:env.OLLAMA_URL||'http://host.docker.internal:11434',chatModel:env.CHAT_MODEL||require('../runtime.cjs').current().chatModel,embeddingModel:env.EMBED_MODEL||'nomic-embed-text:latest',embeddingDevice:env.AUTO_PM_INTELLIGENCE_EMBED_DEVICE||'cpu',qualifiedLocalEngine:env.AUTO_PM_INTELLIGENCE_LOCAL_OLLAMA==='1',timeoutMs:30000});
 if(!env.AUTO_PM_INTELLIGENCE_MODEL_IDENTITY)throw Error('Pinned embedding model identity required');
 const admission=require('./admission.cjs').createAdmission({pool,model:env.CHAT_MODEL||require('../runtime.cjs').current().chatModel});
 const service=require('./service.cjs').createService({pool,refreshProvider,resolveKey:executionAuthority?.resolveKey,bindings:readBindings,vectorCandidates:env.AUTO_PM_INTELLIGENCE_VECTOR==='1'?require('./vector-candidates.cjs').createCandidates():undefined,modelIdentity:env.AUTO_PM_INTELLIGENCE_MODEL_IDENTITY,embed:(...args)=>adapter.embed(...args),embedMany:adapter.embedMany,infer:(body,options)=>admission.run(()=>options.onToken?adapter.stream(body,options):adapter.infer(body,options)),busy:async()=>!await admission.available(),resourceStats:async()=>{
  const r=await fetch(new URL('/api/ps',env.OLLAMA_URL||'http://host.docker.internal:11434'),{redirect:'error',signal:require("./../timeout-policy.cjs").signal("workspace.intelligence.runtime.request.1",5000)});if(!r.ok)throw Error('Resource inventory unavailable');const data=await r.json();return {loadedModels:(data.models||[]).map(m=>({name:m.name,bytes:m.size,vramBytes:m.size_vram})),embeddingDevice:env.AUTO_PM_INTELLIGENCE_EMBED_DEVICE||'cpu'};
 }});
 const http=require('./http.cjs').createHandler({service,origin:env.IAM_PUBLIC_ORIGIN});
 let toolHttp,dispatch;
 if(executionAuthority){
  const readGateway=require('./agent-gateway.cjs').createReadGateway({service});
  const agent=require('./agent.cjs'),loadAuthority=require('../iam/authority.cjs').loader(pool,{refreshProvider});
  dispatch=readGateway.wrap(require('../iam/dispatch.cjs').createDispatcher({pool,resolveKey:executionAuthority.resolveKey,loadAuthority,resolveResource:(db,{claims,resourceId})=>executionAuthority.resolveResource(db,{projectId:claims.projectId,resourceId}),operations:{'content.view':readGateway.operation,'documents.edit':agent.createAgentIndexing({}),'execution.summary':agent.createAgentHealth()}}));
  toolHttp=require('../iam/tool-http.cjs').createToolHandler({resolveKey:executionAuthority.resolveKey,loadAuthority,resolveResource:executionAuthority.resolveResource,dispatch,audit:event=>require('../iam/transaction.cjs').transaction(pool,db=>require('../iam/audit.cjs').append(db,event))});
 }
 async function schedule(){
  if(!env.AUTO_PM_INTELLIGENCE_SCHEDULE_FILE||!executionAuthority)return;
  const entries=JSON.parse(fs.readFileSync(env.AUTO_PM_INTELLIGENCE_SCHEDULE_FILE,'utf8'));if(!Array.isArray(entries))throw Error('Explicit service schedule bindings required');
  for(const entry of entries){
   const credential=env[entry.credentialEnv];if(!credential)continue;
   const sources=(await pool.query("SELECT id,next_sync FROM rag.sources WHERE collection_id=$1 AND state='active' AND next_sync<=now()",[entry.collectionId])).rows;
   for(const source of sources){
    try{
    const runKey='rag:'+source.id+':'+new Date(source.next_sync).getTime(),key=await executionAuthority.issuerKey();
    const authorization=await require('../iam/services.cjs').start(pool,{grantId:entry.grantId,policyId:entry.policyId,actions:['content.view','documents.edit'],resources:[entry.collectionId],credential,verifyCredential:async(ref,presented,actor)=>ref===entry.credentialRef&&actor===entry.serviceId&&require('node:crypto').timingSafeEqual(require('node:crypto').createHash('sha256').update(presented).digest(),require('node:crypto').createHash('sha256').update(credential).digest()),resolveResource:executionAuthority.resolveResource,...key,audience:'auto-pm:tool-gateway',runKey});
    await dispatch({token:authorization.token,operation:'documents.edit',resourceId:entry.collectionId,input:{sourceId:source.id},idempotencyKey:runKey+':'+Math.floor(Date.now()/120000),correlationId:require('node:crypto').randomUUID()});
    }catch{console.error('Auto-RAG schedule authority unavailable');}
   }
  }
 }
 // Authority renewal must keep running while a large source is being scanned.
 const loops=require('./loops.cjs').startLoops({tick:()=>service.tick(),schedule,onError:kind=>console.error('Auto-RAG '+kind+' unavailable')});
 return {service,http,toolHttp,dispatch,schedule,close:loops.close};
}
module.exports={createRuntime};
