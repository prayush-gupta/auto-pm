'use strict';
const {createHash}=require('node:crypto');

const digest=value=>createHash('sha256').update(value).digest('hex');
const field=(name,label,type='text',required=true)=>({name,label,type,required,...(type==='password'?{secret:true}:{})});
const success=(data,receipt)=>({state:'succeeded',data,...(receipt?{receipt}:{})});
const pending=(data,receipt)=>({state:'pending',data,receipt});
const failure=(code,message,state='failed',retryable=false)=>({state,error:{code,message,retryable}});
const uncertain=(message,receipt)=>({...failure('RECONCILIATION_REQUIRED',message,'uncertain',true),...(receipt?{receipt}:{})});
function requireValue(condition,code,message){
 if(!condition)throw Object.assign(Error(message),{safe:true,code});
}
async function authorize(ctx,action){
 const authority=await ctx.authorize(action);
 requireValue(authority,'ACCESS_DENIED','Current integration authority is required.');
 ctx.signal?.throwIfAborted();
 return authority;
}
function bounded(value,max){
 return typeof value==='string'?value.slice(0,max):undefined;
}
function url(value){
 let parsed;
 try{parsed=new URL(value);}catch{}
 requireValue(parsed&&['http:','https:'].includes(parsed.protocol)&&!parsed.username&&!parsed.password,
  'INVALID_URL','Select a valid reference URL without embedded credentials.');
 return parsed;
}
function binding(input,ctx){
 return ctx.connection.resources??input.resource??{};
}
function adapter(descriptor,handlers){
 return {descriptor:{...descriptor,operations:Object.keys(handlers)},async perform(operation,input,ctx){
  if(!Object.hasOwn(handlers,operation))return failure('UNSUPPORTED','This operation is unavailable.','unsupported');
  try{return await handlers[operation](input??{},ctx);}
  catch(error){
   if(error?.uncertain||error?.code==='RECONCILIATION_REQUIRED')return uncertain('The original attempt could not be confirmed.');
   if(error?.safe)return failure(error.code,error.message,'failed',Boolean(error.retryable));
   if([401,403].includes(error?.status))return failure('PROVIDER_PERMISSION','The connected identity cannot access the selected resource.');
   if(error?.status===404)return failure('RESOURCE_UNAVAILABLE','The selected resource was not available to the connected identity.');
   if(operation==='startRun')return uncertain('The start outcome could not be confirmed.');
   return failure('PROVIDER_UNAVAILABLE','The provider could not return a verified response.','failed',true);
  }
 }};
}
module.exports={adapter,authorize,binding,bounded,digest,failure,field,pending,requireValue,success,uncertain,url};
