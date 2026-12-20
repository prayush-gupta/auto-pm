'use strict';
const crypto=require('node:crypto'),{authorizeTool}=require('./gateway.cjs');
function ingressLimit({now=Date.now,limit=60,windowMs=60000,maximumPeers=2048}={}){
 const peers=new Map();
 const allow=address=>{
  const at=now();for(const [key,value] of peers)if(value.until<=at)peers.delete(key);
  let entry=peers.get(address);
  if(!entry){if(peers.size>=maximumPeers)return false;entry={until:at+windowMs,count:0};peers.set(address,entry);}
  if(entry.count>=limit)return false;
  entry.count++;return true;
 };
 // Successful authorization refunds its provisional ingress charge. Healthy
 // workers must not exhaust an invalid-request budget through current-state polls.
 allow.success=address=>{const entry=peers.get(address);if(entry&&entry.count>0)entry.count--;};
 return allow;
}
// Registry/resolver/audit are trusted backend dependencies, never model input.
// Mutation handlers must recheck within their own transaction or enqueue an
// authorized outbox operation. This boundary does not grant arbitrary SQL/shell.
function createToolHandler({resolveKey,loadAuthority,resolveResource,operations,audit,allowIngress=ingressLimit(),dispatch}){
 if(process.env.AUTO_PM_IAM_MODE==='enforce'&&typeof dispatch!=='function')throw Error('Transactional protected dispatch required');
 if(![resolveKey,loadAuthority,resolveResource,audit,allowIngress].every(v=>typeof v==='function')||(!operations&&typeof dispatch!=='function'))throw Error('Authoritative gateway dependencies required');
 const registry=new Map(Object.entries(operations||{}));
 return async(req,res)=>{
  const reply=(status,value)=>{res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});res.end(JSON.stringify(value));};
  if(req.url!=='/v1/tools')return reply(404,{error:'Unknown gateway route'});
  if(req.method!=='POST')return reply(405,{error:'POST required'});
  if(!allowIngress(req.socket.remoteAddress||'unknown'))return reply(429,{error:'Gateway request limit'});
  let authorized,operation,correlationId=crypto.randomUUID();
  try{
   const token=/^Bearer ([A-Za-z0-9_.-]+)$/.exec(req.headers.authorization||'')?.[1];
   if(!token||token.length>16384||req.headers['content-type']?.split(';')[0]!=='application/json')throw Error('Invalid gateway request');
   let raw='';for await(const chunk of req){raw+=chunk;if(Buffer.byteLength(raw)>65536)throw Error('Gateway request too large');}
   const body=JSON.parse(raw);
   if(!body||Array.isArray(body)||Object.keys(body).some(k=>!['operation','resourceId','input','idempotencyKey'].includes(k))||typeof body.operation!=='string'||typeof body.resourceId!=='string'||!body.resourceId||body.resourceId.length>200)throw Error('Invalid gateway scope');
   operation=body.operation;
   if(dispatch){
    const outcome=await dispatch({token,operation,resourceId:body.resourceId,input:body.input,idempotencyKey:body.idempotencyKey,correlationId});
    allowIngress.success?.(req.socket.remoteAddress||'unknown');
    return reply(200,{result:outcome.value,correlationId:outcome.correlationId});
   }
   const execute=registry.get(operation);if(typeof execute!=='function')throw Error('Unsupported gateway action');
   authorized=await authorizeTool({token,operation,resourceId:body.resourceId,resolveKey,loadAuthority,resolveResource});
   const event={actorId:authorized.claims.userId,serviceId:authorized.claims.serviceId,workspaceId:authorized.claims.workspaceId,projectId:authorized.claims.projectId,operation,resource:authorized.resource.id,correlationId};
   await audit({...event,decision:'allowed',payload:{status:'gateway_authorized'}});
   allowIngress.success?.(req.socket.remoteAddress||'unknown');
   const result=await execute({claims:authorized.claims,resource:authorized.resource,input:body.input,correlationId});
   reply(200,{result});
  }catch{
   try{await audit({actorId:authorized?.claims.userId,serviceId:authorized?.claims.serviceId,operation:'gateway.denied',decision:'denied',correlationId,payload:{status:'denied'}});}catch{}
   reply(403,{error:'Tool authorization unavailable or denied'});
  }
 };
}
module.exports={createToolHandler,ingressLimit};
