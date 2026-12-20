'use strict';
const crypto=require('node:crypto');
const {authorizeTool}=require('./gateway.cjs');
const {ingressLimit}=require('./tool-http.cjs');
// Bindings come from qualified backend inventory. Native project IDs/repositories
// must never be accepted from the Runner request or generated model output.
function createRunnerAuthority({resolveKey,loadAuthority,resolveResource,resolveBinding,audit,prompts,onDenied=()=>{},allowIngress=ingressLimit()}){
 if(![resolveKey,loadAuthority,resolveResource,resolveBinding,audit].every(f=>typeof f==='function'))throw Error('Runner authority dependencies required');
 return async(req,res)=>{
  const reply=(status,data)=>{res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store'});res.end(JSON.stringify(data));};
  const promptRequest=req.url==='/v1/runner/prompt';
  if(!['/v1/runner/authority','/v1/runner/prompt'].includes(req.url)||req.method!=='POST')return reply(404,{error:'Unknown route'});
  if(!allowIngress(req.socket.remoteAddress))return reply(429,{error:'Request limit'});
  let authorized;const correlationId=crypto.randomUUID();
  try{
   const token=/^Bearer ([A-Za-z0-9_.-]+)$/.exec(req.headers.authorization||'')?.[1];
   if(!token||req.headers['content-type']?.split(';')[0]!=='application/json')throw Error('Authentication required');
   const chunks=[];let size=0;for await(const chunk of req){const bytes=Buffer.isBuffer(chunk)?chunk:Buffer.from(chunk);size+=bytes.length;if(size>(promptRequest?1048576:4096))throw Error('Request too large');chunks.push(bytes);}
   const body=JSON.parse(Buffer.concat(chunks).toString('utf8'));
   if(!body||Object.keys(body).some(k=>!(promptRequest?['executionId','operation','resourceId','jobId','frozenRequest','context']:['executionId','operation','resourceId','promptKey']).includes(k)))throw Error('Invalid authority request');
   if(body.promptKey&&body.operation!==({'runner.develop':'development.execute','runner.remediate':'development.execute','runner.qaStageOne':'qa.execute'})[body.promptKey])throw Error('Runner prompt action mismatch');
   const result=await authorizeTool({token,operation:body.operation,resourceId:body.resourceId,resolveKey,loadAuthority,resolveResource,audience:'auto-pm:runner'});
   authorized=result;
   if(result.claims.executionId!==body.executionId)throw Error('Foreign execution');
   const binding=await resolveBinding(result);
   const work=binding?.integration?.work;
   const workMatches=work?binding.projectId===result.claims.projectId&&binding.workPackageId===
    require('../integrations/work-identity.cjs').workIdentity(binding.projectId,work.connectionId,work.externalId):
    /^\d+$/.test(String(binding?.projectId))&&/^\d+$/.test(String(binding?.workPackageId));
   if(!binding||!/^[a-f0-9]{64}$/.test(binding.requestHash)||!workMatches||!Array.isArray(binding.repositoryIds)||binding.repositoryIds.some(id=>typeof id!=='string'))throw Error('Qualified Runner binding unavailable');
   let configuration,output;
   const reauthorize=async()=>{
    const current=await authorizeTool({token,operation:body.operation,resourceId:body.resourceId,resolveKey,loadAuthority,resolveResource,audience:'auto-pm:runner'});
    const next=await resolveBinding(current);
    const stable=value=>({...value,...(value.modelBinding?{modelBinding:{...value.modelBinding,verifiedAt:0}}:{})});
    if(current.claims.executionId!==body.executionId||JSON.stringify(stable(next))!==JSON.stringify(stable(binding)))throw Error('Runner authority changed');
   };
   if(promptRequest){if(!prompts)throw Error('Runner prompt execution unavailable');output=await prompts.execute({result,binding,body,reauthorize});}
   else if(body.promptKey){if(!prompts)throw Error('Runner prompt configuration unavailable');configuration=await prompts.pin({result,binding,key:body.promptKey,reauthorize});}
   await audit({actorId:result.claims.userId,serviceId:result.claims.serviceId,workspaceId:result.claims.workspaceId,projectId:result.claims.projectId,
    operation:'runner.authorize',resource:body.resourceId,decision:'allowed',correlationId,payload:{status:'authorized'}});
   allowIngress.success?.(req.socket.remoteAddress);
   if(promptRequest)return reply(200,output);
   reply(200,{executionId:result.claims.executionId,userId:result.claims.userId,serviceId:result.claims.serviceId,workspaceId:result.claims.workspaceId,projectId:result.claims.projectId,
    ...(binding.modelBinding?{modelBinding:binding.modelBinding}:{}),...(configuration?{promptConfiguration:configuration}:{}),
    ...(binding.integration?{integration:binding.integration}:{}),requestHash:binding.requestHash,resourceId:result.resource.id,nativeProjectId:String(binding.projectId),workPackageId:String(binding.workPackageId),repositoryIds:binding.repositoryIds});
  }catch(error){try{await audit({actorId:authorized?.claims.userId,serviceId:authorized?.claims.serviceId,workspaceId:authorized?.claims.workspaceId,projectId:authorized?.claims.projectId,operation:'runner.authorize',resource:authorized?.resource.id,decision:'denied',correlationId,payload:{status:'denied'}});}catch{}onDenied(error);if(error.providerError||error.noRetry)return reply(error.providerError?502:409,{error:error.message,code:error.code,noRetry:true,provider_status:error.upstreamStatus});return reply(403,{error:'Runner authority unavailable or denied'});}
 };
}
module.exports={createRunnerAuthority};
