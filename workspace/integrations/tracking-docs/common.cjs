'use strict';
const {createHash}=require('node:crypto');
const ok=(data,receipt)=>({state:'succeeded',data,receipt});
const fail=(code,message,retryable=false,state='failed')=>({state,error:{code,message,retryable}});
function reject(code,message){throw Object.assign(Error(message),{code,safe:true});}
function id(value){
 if(typeof value!=='string'||!value||value.length>240||/[\u0000-\u001f]/.test(value))reject('INVALID_ID','A valid native ID is required.');
 return encodeURIComponent(value).replace(/\./g,'%2E');
}
function bounded(value,max=64000){
 if(typeof value!=='string'||Buffer.byteLength(value)>max)reject('INVALID_CONTENT','Content exceeds the supported size or format.');
 return value;
}
const mark=ctx=>'auto-pm-operation:'+createHash('sha256').update(String(ctx.operation.id)).digest('hex');
const same=(a,b)=>String(a)===String(b);
const receipt=item=>({externalId:item.externalId,revision:item.revision,url:item.url});
const fields=[
 {name:'baseUrl',label:'Service URL',type:'url',required:true},
 {name:'token',label:'Access token',type:'password',required:true,secret:true}
];
const field=(name,label,required=false)=>({name,label,type:'text',required});
const reads={tracking:['listWork','getWork','listComments'],docs:['listDocuments','getDocument']};
const writes={tracking:['createWork','updateWork','setRelations','addComment','transitionWork'],docs:['createDocument','updateDocument']};
function adapter({id:providerId,label,edition='Hosted',dimension,extra=[],capabilities={},client}){
 const operations=['probe','validateResource',...reads[dimension],...writes[dimension]];
 const lifecycle=dimension==='tracking'?[
  field('groomingPendingStatus','Native status awaiting grooming'),
  field('groomingPendingTransition','Native grooming transition (when required)'),
  field('groomingFailedStatus','Native grooming failure status'),
  field('blockerStatus','Native blocked status'),
  field('groomingReadyStatus','Native grooming ready status'),
  field('prerequisiteDoneStatus','Native completed prerequisite status'),
  field('groomingRetryTransition','Native retry transition (when required)'),
  field('blockerReleaseTransition','Native blocker release transition (when required)')
 ].map(setting=>({...setting,additive:true})):[];
 return {descriptor:{id:providerId,dimension,label,edition,transport:'http',fields:[...fields,...extra,...lifecycle],operations,capabilities},
 async perform(operation,input,ctx){
  if(!operations.includes(operation))return fail('UNSUPPORTED','Operation unavailable.',false,'unsupported');
  const write=writes[dimension].includes(operation);
  let sent=false,acknowledged=false,remoteMutation=false;
  try{
   await ctx.authorize(write?'publish':'read');
   const request=async(method,path,body,query)=>{
    const response=await ctx.request({method,path,body,query});
    if(sent&&['POST','PUT','PATCH','DELETE'].includes(method)){
     const readPost=path==='/graphql'?!body?.query?.startsWith('mutation'):
      /^\/api\/.+\.(?:info|list)$/.test(path);
     if(!readPost)remoteMutation=true;
    }
    return response;
   };
   const api=client(request,input.resource||{},ctx);
   if(operation==='probe')return ok(await api.probe());
   if(operation==='validateResource')return ok(await api.validate());
   if(!write)return ok(await api[operation](input));
   const marker=mark(ctx);
   const creating=operation.startsWith('create');
   const adding=operation==='addComment';
   const get=dimension==='tracking'?api.getWork:api.getDocument;
   const lookup=async prior=>{
    if(creating){
     if(prior?.externalId){
      const item=await get({...input,externalId:prior.externalId});
      if(api.hasMarker(item,marker))return item;
     }
     return api.findCreated(input,marker);
    }
    if(adding)return (await api.listComments(input)).find(comment=>comment.content?.includes(marker));
    const current=await get(input);
    return await api.verify?.(operation,current,input)?current:undefined;
   };
   const found=await ctx.reconcile(lookup);
   if(found){await ctx.record(receipt(found));return ok(found,receipt(found));}
   const current=creating?null:await get(input);
   if(!creating&&!adding&&(!input.expectedRevision||!same(input.expectedRevision,current.revision)))
    return fail('REVISION_CONFLICT','The remote revision changed. Refresh and review the current content.');
   if(operation==='transitionWork'&&input.expectedStatus!==undefined&&!same(input.expectedStatus,current.status))
    return fail('STATUS_CONFLICT','The remote work is outside the expected source status.');
   await ctx.authorize('publish');
   sent=true;
   const response=await api[operation](input,{current,marker});
   acknowledged=true;
   if(creating&&response?.externalId)await ctx.record({externalId:response.externalId});
   const confirmed=adding?(await api.listComments(input)).find(comment=>comment.content?.includes(marker)):
    await get({...input,externalId:response?.externalId||input.externalId});
   if(!confirmed||(creating&&!api.hasMarker(confirmed,marker))||
     (!creating&&!adding&&api.verify&&!await api.verify(operation,confirmed,input)))
    return fail('READ_BACK_REQUIRED','The remote write could not be verified.',true,'uncertain');
   await ctx.record(receipt(confirmed));
   return ok(confirmed,receipt(confirmed));
  }catch(error){
   if(acknowledged||remoteMutation)return fail('READ_BACK_REQUIRED','The provider accepted the write but its result still needs verification.',true,'uncertain');
   if(error.uncertain)return fail(error.code,error.message,true,'uncertain');
   const status=error.status;
   if(status===401||status===403)return fail('ACCESS_DENIED','The provider denied credential or resource access.');
   if(status===404)return fail('RESOURCE_NOT_FOUND','The selected resource was not found.');
   if(status===409||status===412)return fail('REVISION_CONFLICT','The remote revision changed or the provider rejected a conflicting write.');
   if(error.safe)return fail(error.code,error.message,error.retryable,error.uncertain?'uncertain':'failed');
   if(status===400||status===422)return fail('PROVIDER_VALIDATION','The provider rejected the configured fields or requested change.');
   return fail('PROVIDER_UNAVAILABLE',sent?'The remote outcome requires read-back before another attempt.':'The provider could not be reached.',true,sent?'uncertain':'failed');
  }
 }};
}
function check(condition){if(!condition)reject('RESOURCE_MISMATCH','The remote record is outside the selected resource.');}
function record(raw,externalId,revision,extra){
 if(externalId==null||revision==null)reject('INVALID_RESPONSE','The provider omitted the native identity or revision.');
 return {externalId:String(externalId),revision:String(revision),...extra};
}
function markerText(content,marker){return bounded(content||'')+'\n\n'+marker;}
function verifyFields(item,desired,keys){
 return keys.every(key=>desired[key]===undefined||same(item[key],desired[key]));
}
module.exports={adapter,id,bounded,mark,field,check,record,markerText,verifyFields,fail,reject,ok,same};
