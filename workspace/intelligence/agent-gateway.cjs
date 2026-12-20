'use strict';
const {AsyncLocalStorage}=require('node:async_hooks'),{text,uuid}=require('./contracts.cjs');
// Keep the existing signed dispatcher/audit/receipt boundary short. Slow model
// and native reads run after COMMIT and reauthorize through the shared service.
function createReadGateway({service}){
 const requests=new AsyncLocalStorage();
 async function operation(context){
  const pending=requests.getStore(),input=context.input;
  if(!pending||context.operation!=='content.view'||context.resource.kind!=='knowledge_collection'||!input)throw Error('Scoped agent read required');
  if(input.validateReferences!==undefined){
   if(Object.keys(input).some(k=>k!=='validateReferences')||!Array.isArray(input.validateReferences)||!input.validateReferences.length||input.validateReferences.length>30)throw Error('Invalid evidence validation');
   pending.references=input.validateReferences.map(ref=>{if(!ref||Object.keys(ref).some(k=>!['sourceId','id','version'].includes(k)))throw Error('Invalid evidence reference');return {sourceId:uuid(ref.sourceId),id:text(ref.id,1000),version:text(ref.version,200),projectId:context.claims.projectId};});
  }else{
   if(Object.keys(input).some(k=>!['query','limit'].includes(k)))throw Error('Scoped agent read required');
   text(input.query);if(input.limit!==undefined&&(!Number.isInteger(input.limit)||input.limit<1||input.limit>30))throw Error('Invalid agent result budget');
  }
  pending.context={actorId:context.claims.userId,sessionId:context.execution.sessionId||null,claims:{...context.claims},resource:{...context.resource}};
  return {status:'read_authorized'};
 }
 function wrap(dispatch){return async request=>{
  if(request.operation!=='content.view')return dispatch(request);
  const pending={};return requests.run(pending,async()=>{
   const receipt=await dispatch(request);if(!pending.context)throw Error('Agent read authority unavailable');
   if(pending.references)return {...receipt,value:{valid:!!await service.evidence(pending.context,pending.references)}};
   const result=await service.search(pending.context,{query:request.input.query,limit:request.input.limit??10,mode:'hybrid',projectIds:[pending.context.claims.projectId]});
   return {...receipt,value:result.results.map(r=>({id:r.id,sourceId:r.sourceId,version:r.version,title:r.title,source:r.source,projectId:r.projectId,excerpt:r.excerpt,url:r.url,updatedAt:r.updatedAt,score:r.score}))};
  });
 };}
 return {operation,wrap};
}
module.exports={createReadGateway};
