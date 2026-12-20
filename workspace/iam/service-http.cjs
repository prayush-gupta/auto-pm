'use strict';
const {start}=require('./services.cjs');
const {ingressLimit}=require('./tool-http.cjs');
// Dedicated scheduler ingress. It never accepts an administrative session or
// caller-selected token audience, signing key, credential reference or identity.
function createServiceHandler({pool,verifyCredential,resolveResource,privateKey,kid,audit,allowIngress=ingressLimit()}){
 if(!pool||typeof verifyCredential!=='function'||typeof resolveResource!=='function'||!privateKey||!kid)throw Error('Scheduler authority required');
 return async(req,res)=>{
  const reply=(status,result)=>{res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store'});res.end(JSON.stringify(result));};
  if(req.url!=='/v1/scheduled-executions'||req.method!=='POST')return reply(404,{error:'Unknown scheduler route'});
  if(!allowIngress(req.socket.remoteAddress))return reply(429,{error:'Request limit'});
  try{
   const credential=/^Bearer ([A-Za-z0-9_.-]{24,1024})$/.exec(req.headers.authorization||'')?.[1];
   if(!credential||req.headers['content-type']?.split(';')[0]!=='application/json')throw Error('Service credential required');
   let raw='';for await(const chunk of req){raw+=chunk;if(Buffer.byteLength(raw)>16384)throw Error('Request too large');}
   const body=JSON.parse(raw);
   if(!body||Array.isArray(body)||Object.keys(body).some(k=>!['grantId','policyId','actions','resources','runKey'].includes(k))||typeof body.runKey!=='string')throw Error('Explicit scheduled run required');
   const result=await start(pool,{...body,credential,verifyCredential,resolveResource,privateKey,kid,audit,audience:'auto-pm:n8n'});
   allowIngress.success?.(req.socket.remoteAddress);
   return reply(200,result);
  }catch{return reply(403,{error:'Scheduled authority unavailable or denied'});}
 };
}
module.exports={createServiceHandler};
