'use strict';
const control=require('./project-control.cjs');
const ownerContext=new (require('node:async_hooks').AsyncLocalStorage)();
function forFeature(service){
 // Blocker service calls receive a feature UUID, or an outbox event carrying it.
 return Object.fromEntries(Object.entries(service).map(([name,fn])=>[name,(first,...rest)=>
  ownerContext.run(name==='deliver'?first.project_id:first,()=>fn(first,...rest))]));
}
function operator(){
 if(!process.env.IAM_CONTROL_DATABASE_URL)throw Error('Project integration store unavailable');
 const pool=new (require('pg').Pool)({connectionString:process.env.IAM_CONTROL_DATABASE_URL,max:2,allowExitOnIdle:true});
 const manager=require('./integrations/index.cjs').createRuntime(pool,process.env);
 if(!manager)throw Error('Project integration key store unavailable');
 return {manager,close:()=>pool.end()};
}
function scopeOf({parentId,featureId,projectId}){
 if(parentId)return {parentId};
 const current=featureId||ownerContext.getStore()||control.currentFeature()||require('./iam/context.cjs').storage.getStore()?.request?.scope?.projectId;
 return {featureId:current,projectId};
}
async function withService(scope,providerId,run){
 const manager=scope.manager||require('./iam/runtime.cjs').integrations();
 if(!manager?.withProjectService)throw Error('Project integrations are unavailable');
 return manager.withProjectService(scopeOf(scope),providerId,run);
}
function client({parentId,featureId,projectId,manager,missingAsNull=false,signal}={}){
 return async(method,path,body)=>{
  const integrations=manager||require('./iam/runtime.cjs').integrations();
  if(!integrations?.openProjectRequest)throw Error('Project integrations are unavailable');

  try{
   const owner=scopeOf({parentId,featureId,projectId}),abort=control.signal(signal);
   const request=()=>integrations.openProjectRequest(owner,method,path,body,abort);
   return await (method==='GET'?require('./grooming-recovery.cjs').safeRead(request,{signal:abort}):request());
  }catch(error){
   if(missingAsNull&&method==='GET'&&error.status===404)return null;
   throw error;
  }
 };
}
function reader(scope={}){
 return (projectId,offset)=>client({...scope,projectId})('GET','/api/v3/work_packages?'+new URLSearchParams({
  filters:JSON.stringify([{project:{operator:'=',values:[String(projectId)]}}]),pageSize:'100',offset:String(offset)
 }));
}
module.exports={client,reader,withService,forFeature,operator};
