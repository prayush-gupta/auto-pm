'use strict';
const fs=require('node:fs');
const {secretStore}=require('../iam/secrets.cjs');
const {storage}=require('../iam/context.cjs');
const {createManager}=require('./core/manager.cjs');
const runner=require('./runner.cjs');
const files={
 '/integrations':['index.html','text/html'],
 '/integration-manager.html':['integration-manager.html','text/html'],
 '/integration-manager.js':['integration-manager.js','text/javascript'],
 '/integration-manager.css':['integration-manager.css','text/css']
};
function credentialStore(env){
 if(env.IAM_ENCRYPTION_KEY_FILE)return secretStore(fs.readFileSync(env.IAM_ENCRYPTION_KEY_FILE));
 return require('../project-api-keys.cjs').masterStore(env);
}
function createRuntime(pool,env){
 function managed(options){
  const manager=createManager(options);
  const callbacks=require('./retained.cjs').retained(pool,manager);
  return Object.assign(manager,require('./independent.cjs').independent(callbacks),{
   independentEvidence:callbacks.evidence,resolveIndependent:callbacks.resolve,revokeIndependent:callbacks.revoke,
   reserveIndependent:callbacks.reserve,recoverIndependent:callbacks.recover
  });
 }
 if(env.IAM_ENCRYPTION_KEY_FILE)return managed({pool,secrets:credentialStore(env),runLocal:runner.runLocal});
 if(!env.AUTO_PM_API_KEYS_MASTER_KEY_FILE)return null;
 let secrets;
 try{secrets=credentialStore(env);}catch{return null;}
 return managed({pool,secrets,runLocal:runner.runLocal});

}
function denied(){return Object.assign(Error('Integration access denied.'),{safe:true,code:'ACCESS_DENIED'});}
function requestRuntime(){return storage.getStore()?.integrationManager;}
async function executionOperation(featureId,connectionId,operation,resolveAuthority,requestKey){
 const runtime=requestRuntime();
 if(!runtime?.manager)throw Error('Integration Manager unavailable.');
 return runtime.manager.perform({featureId},connectionId,operation,{},{
  requestKey,authorize:async(action,scope,db)=>{
   if(action==='publish'&&operation==='publishRun'){
    if(!await runtime.authorize('publish',scope,db)||!await runtime.authorize('execute',scope,db))throw denied();
   }else if(!['read','execute'].includes(action)||!await runtime.authorize(action,scope,db))throw denied();
   return resolveAuthority(scope,db,action);
  }
 });
}
async function executionSettings(featureId){
 const runtime=requestRuntime();
 if(!runtime?.manager)return null;
 return runtime.manager.list({featureId},runtime.authorize);
}

async function connections(featureId){
 const runtime=requestRuntime();
 if(!runtime?.manager)throw Error('Integration Manager unavailable.');
 return (await runtime.manager.list({featureId},runtime.authorize)).connections;
}
async function boundConnection(featureId,connectionId){
 const connection=(await connections(featureId)).find(item=>item.connectionId===connectionId);
 if(!connection||connection.status!=='verified')throw Error('Select a verified integration connection for this Feature.');
 return connection;
}
async function http({manager,authorize,featureId,method,body,query,reply,resolveDesign}){
 if(!manager)return reply(503,{error:'Integration credential storage is unavailable.'});
 const hint={featureId};
 try{
  if(method==='GET'){
   const operation=query?.get('operation');
   if(operation==='researchPlatform')return reply(200,await manager.research(featureId,authorize,'platform'));
   if(operation==='researchSettings')return reply(200,await manager.research(featureId,authorize));
   if(!operation)return reply(200,await manager.list(hint,authorize));
   if(!['listDocuments','getDocument','listWork','getWork','listComments','getReference','getSnapshot'].includes(operation))
    return reply(405,{error:'Unsupported integration read.'});
   const result=await manager.perform(hint,query.get('connectionId'),operation,{
    externalId:query.get('externalId')||undefined,cursor:query.get('cursor')||undefined,
    expectedRevision:query.get('expectedRevision')||undefined
   },{authorize,resolveDesign});
   return reply(result.state==='succeeded'?200:result.error?.code==='ACCESS_DENIED'?403:422,result);
  }
  if(body.action==='researchSettings'){
   await manager.research(featureId,authorize,'settings',body);
   return reply(200,{saved:true});
  }
  if(body.action==='verify'){
   const result=await manager.perform(hint,body.connectionId,'validateResource',{}, {authorize,configure:true,resolveDesign});
   return reply(result.state==='succeeded'?200:result.error?.code==='ACCESS_DENIED'?403:422,result);
  }
  if(body.action==='executorSettings')return reply(200,await manager.change(hint,body,authorize));
  return reply(403,{error:'Manage connections and credentials in the parent project.'});
 }catch(error){
  return reply(error.code==='ACCESS_DENIED'?403:error.safe?400:503,{error:error.safe?error.message:'Integration Manager unavailable.'});
 }
}
async function nativeOperation(featureId,connectionId,operation,input,options={}){
 const runtime=requestRuntime();
 if(!runtime?.manager)throw Error('Integration Manager unavailable.');
 const authorize=async(action,scope,db)=>{
  if(action==='read'){
   const allowed=await runtime.authorize(action,scope,db);
   return allowed&&options.workId?{scope:{workId:options.workId}}:allowed;
  }
  if(action==='publish'&&options.authorizePublish){
   await runtime.authorize(action,scope,db);
   return options.authorizePublish(scope);
  }
  throw denied();
 };
 return runtime.manager.perform({featureId},connectionId,operation,input,{
  authorize,requestKey:options.requestKey,resolveDesign:options.resolveDesign
 });
}
async function designSnapshot(db,feature,body,actor){
 const store=require('../design-references/store.cjs');
 const workId=body.storyId==null?undefined:String(body.storyId);
 if(body.expectedRevision!==undefined&&(typeof body.expectedRevision!=='string'||body.expectedRevision.length>200))
  throw Error('Select a valid design revision.');
 if(workId&&!/^\d{1,20}$/.test(workId))throw Error('Select a valid story ID.');
 if(workId){
  const {openProjectId}=require('../execution.cjs');
  const {client}=require('../planning-v2/publication.cjs');
  const tracker=openProjectId(feature);
  const row=await client({projectId:tracker})('GET','/api/v3/work_packages/'+workId);
  if(String(row._links?.project?.href?.split('/').pop())!==String(tracker))
   throw Error('Story belongs to another tracker project.');
  await require('../feature-tracker-scope.cjs').assertOwned(db,feature.id,workId);
 }
 const result=await nativeOperation(feature.id,body.integrationConnectionId,'getSnapshot',{expectedRevision:body.expectedRevision},{
  workId,
  resolveDesign:(scope,bundleHash)=>resolveSavedDesign(db,scope,bundleHash,workId)
 });
 if(result.state==='succeeded'&&result.data?.mode!=='link-only'){
  result.data=await store.retainIntegrationSnapshot(db,feature,{connectionId:body.integrationConnectionId,workId,data:result.data},actor);
 }
 return result;
}
async function resolveSavedDesign(db,scope,bundleHash,workId,{configure=false}={}){
 const {rows:[feature]}=await db.query('SELECT id,content FROM pm_workspace.features WHERE id=$1 AND parent_project_id=$2',
  [scope.featureId,scope.projectId]);
 const record=feature?.content?.uxDelivery?.bundles?.[bundleHash];
 const selection=record?.manifest?.scope;
 if(!selection||(!configure&&selection.storyIds.length&&!selection.storyIds.includes(workId))||
  (selection.featureIds.length&&!selection.featureIds.includes(feature.id)))return undefined;
 return require('../design-references/store.cjs').resolve(db,feature,workId,
  {bundleHash,manifestReference:record.manifestReference});
}
module.exports={independent:require('./independent.cjs').independent,executionSettings,files,createRuntime,denied,http,nativeOperation,designSnapshot,resolveSavedDesign,executionOperation,boundConnection,connections};

module.exports.credentialStore=credentialStore;
