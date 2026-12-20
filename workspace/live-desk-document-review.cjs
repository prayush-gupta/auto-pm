'use strict';
const {AsyncLocalStorage}=require('node:async_hooks');
const {randomUUID}=require('node:crypto');
const context=new AsyncLocalStorage();let pool;
function configure(value){pool=value;}
function active(){return !!context.getStore();}
async function run(evidence,fn){
 if(!pool)return fn(async()=>{});
 const story=evidence.story,trackerProject=Number(story?._links?.project?.href?.split('/').pop());
 let projectId=require('./tracing.cjs').projectId();
 try{
  const owner=trackerProject&&story?.id&&await require('./feature-tracker-scope.cjs').resolveOwner(pool,trackerProject,story.id);
  projectId=owner&&(!projectId||projectId===owner.id)?owner.id:null;
 }catch{projectId=null;console.error('Document review activity binding unavailable');}
 if(!projectId||!story?.id)return fn(async()=>{});
 const activity='document-review:'+story.id+':'+(story.lockVersion??0),invocation=randomUUID();let sequence=0;
 let progress={reviewed:0,total:evidence.sources.length,phase:'reviewing',current_document:'Preparing document review',chunk:0,chunks:0};
 const emit=async(type,summary)=>{
  try{await require('./live-desk.cjs').ingest(pool,{event_uid:invocation+':'+sequence++,project_id:projectId,activity_id:activity,source:'workspace',agent_id:'groom',story_id:String(story.id),work_package_id:String(story.id),type,payload:{activity_label:'Story #'+story.id+' · Document review',summary,document_review:progress}});}
  catch{console.error('Document review progress recording unavailable');}
 };
 const update=async value=>{progress={...progress,...value};await emit('execution.progress',progress.reviewed+' of '+progress.total+' documents reviewed · '+(value.resumed?'Resumed saved chunk · ':'')+progress.current_document);};
 return context.run({activity},async()=>{
  await emit('execution.started','Reviewing documents for '+story.subject);
  try{
   const result=await fn(update);progress={...progress,phase:'ready',current_document:'Document review complete. Preparing grooming.'};
   await emit('execution.completed','Document review complete: '+progress.reviewed+' of '+progress.total+'. Sending story for grooming.');return result;
  }catch(error){progress={...progress,phase:'failed'};await emit('execution.failed','Document review stopped: '+error.message);throw error;}
 });
}
module.exports={configure,active,run};
