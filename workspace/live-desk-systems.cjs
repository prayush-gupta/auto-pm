'use strict';
const {AsyncLocalStorage}=require('node:async_hooks'),{randomUUID}=require('node:crypto');
const context=new AsyncLocalStorage();let pool;
function configure(value){pool=value;}
function current(){return context.getStore();}
async function run({projectId,system='workflow',label,storyId,trackerProjectId},fn){
 const parent=current();projectId||=parent?.projectId||require('./tracing.cjs').projectId();
 // A tracker destination cannot identify the Feature, even with one current sibling.
 if(!projectId&&trackerProjectId&&storyId&&pool){
  try{projectId=(await require('./feature-tracker-scope.cjs').resolveOwner(pool,trackerProjectId,storyId))?.id;}
  catch{console.error('Activity package ownership unavailable');}
 }
 if(!pool||!projectId)return fn();
 const id='system:'+randomUUID(),scope={projectId,system,label,storyId:storyId||parent?.storyId};
 async function emit(type,summary){
  const event={event_uid:id+':'+type,project_id:projectId,activity_id:id,source:system,agent_id:system,story_id:scope.storyId?String(scope.storyId):null,type,payload:{activity_label:label,summary}};
  try{await require('./live-desk.cjs').ingest(pool,event);}catch(error){console.error('System activity recording failed:',error.code||error.name);}
 }
 await emit('execution.started',label);
 try{const result=await context.run(scope,fn);await emit('execution.completed',label+' — completed');return result;}
 catch(error){await emit('execution.failed',label+' — needs attention');throw error;}
}
module.exports={configure,current,run};
