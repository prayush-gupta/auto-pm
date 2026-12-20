'use strict';
const crypto=require('node:crypto');
const {authorizeTool,callback}=require('./gateway.cjs');
const {issue}=require('./tokens.cjs');
const {transaction}=require('./transaction.cjs');
const {append}=require('./audit.cjs');
const {ingressLimit}=require('./tool-http.cjs');
function createOrchestration({pool,resolveKey,loadAuthority,resolveResource,privateKey,kid,audit=append,allowIngress=ingressLimit()}){
 if(!pool||![resolveKey,loadAuthority,resolveResource,audit].every(f=>typeof f==='function')||!privateKey||!kid)throw Error('Orchestration authority required');
 return async(req,res)=>{
  const reply=(status,result)=>{res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store'});res.end(JSON.stringify(result));};
  if(req.method!=='POST'||!['/v1/orchestration/authorize','/v1/orchestration/callback'].includes(req.url))return reply(404,{error:'Unknown orchestration route'});
  if(!allowIngress(req.socket.remoteAddress))return reply(429,{error:'Request limit'});
  try{
   const token=/^Bearer ([A-Za-z0-9_.-]+)$/.exec(req.headers.authorization||'')?.[1];
   if(!token||req.headers['content-type']?.split(';')[0]!=='application/json')throw Error('Scoped authentication required');
   let raw='';for await(const chunk of req){raw+=chunk;if(Buffer.byteLength(raw)>8192)throw Error('Request too large');}
   const body=JSON.parse(raw),isCallback=req.url.endsWith('/callback');
   if(!body||Array.isArray(body)||Object.keys(body).some(k=>!(isCallback?['operation','resourceId','idempotencyKey']:['operation','resourceId']).includes(k)))throw Error('Invalid orchestration input');
   const authorize=db=>authorizeTool({token,operation:body.operation,resourceId:body.resourceId,resolveKey,
    loadAuthority:claims=>loadAuthority(db,claims),resolveResource:args=>resolveResource(db,args),audience:isCallback?'auto-pm:callback':'auto-pm:n8n'});
   if(!isCallback){
    const result=await transaction(pool,async db=>{
     await db.query("SELECT pg_advisory_xact_lock_shared(hashtextextended('iam:administration',0))");
     const {claims}=await authorize(db),now=Math.floor(Date.now()/1000);
     const lifetime=Math.min(300,claims.exp-now);
     const execution={executionId:claims.executionId,userId:claims.userId,serviceId:claims.serviceId,workspaceId:claims.workspaceId,projectId:claims.projectId,
      authorizationVersion:claims.authorizationVersion,actions:[body.operation],resources:[body.resourceId]};
     const toolToken=issue({privateKey,kid,audience:'auto-pm:tool-gateway',execution,lifetime});
     const callbackToken=issue({privateKey,kid,audience:'auto-pm:callback',execution,lifetime});
     await audit(db,{actorId:claims.userId,serviceId:claims.serviceId,workspaceId:claims.workspaceId,projectId:claims.projectId,
      operation:'orchestration.authorize',resource:body.resourceId,decision:'allowed',correlationId:crypto.randomUUID(),payload:{status:'issued'}});
     return {toolToken,callbackToken,executionId:claims.executionId,operation:body.operation,resourceId:body.resourceId};
    });
    allowIngress.success?.(req.socket.remoteAddress);
    return reply(200,result);
   }
   if(typeof body.idempotencyKey!=='string'||!/^[-A-Za-z0-9_:]{16,190}$/.test(body.idempotencyKey))throw Error('Invalid callback replay key');
   const initial=await authorize(null);
   const result=await callback(pool,{executionId:initial.claims.executionId,nonce:'workflow:'+body.idempotencyKey,payload:body,
    validate:async db=>{await db.query("SELECT pg_advisory_xact_lock_shared(hashtextextended('iam:administration',0))");await authorize(db);},
    apply:async db=>{
     const receipt=(await db.query('SELECT result FROM iam.callback_receipts WHERE execution_id=$1 AND nonce=$2',[initial.claims.executionId,'tool:'+body.idempotencyKey])).rows[0];
     if(!receipt||receipt.result.operation!==body.operation||receipt.result.resourceId!==body.resourceId)throw Error('Actual scoped gateway dispatch receipt required');
     // The callback acknowledges authoritative dispatch; it cannot claim native
     // completion, upload arbitrary outputs or supply its own success result.
     await audit(db,{actorId:initial.claims.userId,serviceId:initial.claims.serviceId,workspaceId:initial.claims.workspaceId,projectId:initial.claims.projectId,
      operation:'orchestration.callback',resource:body.resourceId,decision:'allowed',correlationId:receipt.result.correlationId,payload:{status:'dispatch_acknowledged'}});
     return {status:'dispatch_acknowledged',dispatch:receipt.result};
    }});
   allowIngress.success?.(req.socket.remoteAddress);
   return reply(200,result);
  }catch{return reply(403,{error:'Orchestration authority unavailable or denied'});}
 };
}
module.exports={createOrchestration};
