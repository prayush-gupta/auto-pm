'use strict';
// Folder exports and indexing share one workflow for manual and daily refreshes.
const fs=require('node:fs/promises'),path=require('node:path'),crypto=require('node:crypto');
const contracts=require('./intelligence/contracts.cjs'),connectors=require('./intelligence/connectors.cjs');
const SOURCES=['openproject','outline','auto-pm','code','databases','infrastructure','uploads'];
const read=async(file,fallback)=>{try{return JSON.parse(await fs.readFile(file,'utf8'));}catch(e){if(e.code==='ENOENT')return fallback;throw e;}};
async function atomic(file,value){const temp=file+'.'+crypto.randomUUID()+'.tmp';await fs.writeFile(temp,JSON.stringify(value,null,2));await fs.rename(temp,file);}
function createService({pool,projects,authorize,admin,root=process.env.AUTO_PM_PROJECTS_ROOT||path.join(__dirname,'..','projects'),bridge,bindings=()=>({}),intakeSources,models=()=>require('./runtime.cjs').current(),rebuildAllowed=true}){
 root=path.resolve(root);let registryQueue=Promise.resolve(),timer,busy=false;
 const active=new Map(),confirmations=new Map();let rebuildRunning=false,rebuildTask;
 const defaults=()=>({embeddingModel:models().embedModel,answerModel:models().chatModel,chunkSize:1200,chunkOverlap:17,retrievalLimit:8,similarityThreshold:0.2,dailyTime:'23:59',enabled:true});
 async function config(){await fs.mkdir(root,{recursive:true});const file=path.join(root,'.config.json'),saved=await read(file,null);if(!saved){const values=defaults();await atomic(file,values);return values;}return {...defaults(),...saved};}
 async function folder(project){
  contracts.uuid(project.id);await fs.mkdir(root,{recursive:true});
  const task=registryQueue.then(async()=>{const lock=path.join(root,'.registry.lock');let acquired=false;const until=require('./timeout-policy.cjs').deadline('rag.registryWait');while(!acquired&&Date.now()<until){try{await fs.mkdir(lock);acquired=true;}catch(e){if(e.code!=='EEXIST')throw e;const stat=await fs.stat(lock).catch(()=>null);if(stat&&require('./timeout-policy.cjs').get('rag.registryLock')!==null&&Date.now()-stat.mtimeMs>require('./timeout-policy.cjs').get('rag.registryLock'))await fs.rmdir(lock).catch(()=>{});else await new Promise(resolve=>setTimeout(resolve,20));}}if(!acquired)throw Error('Project registry is busy');try{const file=path.join(root,'.registry.json'),registry=await read(file,{});let entry=registry[project.id];
   if(!entry){const name=String(project.name||'Project').replace(/[<>:"/\\|?*\x00-\x1f]/g,'-').replace(/[. ]+$/g,'').slice(0,70)||'Project';entry=registry[project.id]={folder:name+'--'+project.id,name:project.name};}
   entry.name=project.name;
   if(path.basename(entry.folder)!==entry.folder||!entry.folder.endsWith('--'+project.id))throw Error('Invalid permanent project mapping');
   const base=path.join(root,entry.folder);await fs.mkdir(path.join(base,'code'),{recursive:true});for(const source of SOURCES)await fs.mkdir(path.join(base,'documents',source),{recursive:true});await atomic(file,registry);return base;
   }finally{await fs.rmdir(lock);}
  });registryQueue=task.catch(()=>{});return task;
 }
 async function status(project){const base=await folder(project),cfg=await config();const state=await read(path.join(base,'.refresh.json'),{});return {...state,projectId:project.id,projectName:project.name,nextScheduled:cfg.enabled?nextRun(cfg.dailyTime):null,scheduleEnabled:cfg.enabled,running:active.has(project.id)};}
 function nextRun(time,now=new Date()){const [h,m]=time.split(':').map(Number),uae=new Date(+now+4*3600000);let next=Date.UTC(uae.getUTCFullYear(),uae.getUTCMonth(),uae.getUTCDate(),h-4,m);if(next<=+now)next+=86400000;return new Date(next).toISOString();}
 async function exportSource(base,source,records){
  const stage=path.join(base,'.export-'+crypto.randomUUID());await fs.mkdir(stage);const manifest={};
  try{for(const raw of records){const r=contracts.record(raw),name=crypto.createHash('sha256').update(r.id).digest('hex')+'.md';manifest[name]={id:r.id,title:r.title,url:r.url,updatedAt:r.updatedAt};await fs.writeFile(path.join(stage,name),'# '+r.title+'\n\nProject ID: '+path.basename(base).slice(-36)+'\nSource: '+source+'\nRecord ID: '+r.id+'\nUpdated: '+r.updatedAt+'\nSource link: '+r.url+'\n\n'+r.content+'\n');}
   const target=path.join(base,'documents',source),backup=path.join(base,'.previous-'+source);await recover(base,source);await fs.rename(target,backup);
   try{await fs.rename(stage,target);}catch(e){await fs.rename(backup,target);throw e;}
   await fs.rm(backup,{recursive:true,force:true});await atomic(path.join(base,'.'+source+'-manifest.json'),manifest);return records.length;
  }finally{await fs.rm(stage,{recursive:true,force:true});}
 }
 async function recover(base,source){const backup=path.join(base,'.previous-'+source),target=path.join(base,'documents',source);try{await fs.access(backup);}catch{return;}const files=await fs.readdir(target).catch(()=>[]);if(!files.length){await fs.rmdir(target).catch(()=>{});await fs.rename(backup,target);}else await fs.rm(backup,{recursive:true,force:true});}
 async function collect(project,base,save){
  const sources={},c=project.content||{},cfg=bindings();
  // Only allowlisted project fields are exported, never connection profiles or settings.
  const own=[{id:project.id,title:project.name,updatedAt:project.updated_at,url:'/#project/'+project.id,content:JSON.stringify({name:project.name,state:project.state,outline:c.finalized?.outline||c.draft,decisions:c.decisions,risks:c.risks,blockers:c.blockers,approvals:c.approvals,activities:c.activities,execution:c.execution},null,2)}];
  for(const turn of c.history||[])for(const attachment of turn.attachments||[]){if(!attachment.text)continue;const r=contracts.record({id:attachment.name||'attachment',title:attachment.name||'Uploaded text',content:attachment.text,updatedAt:project.updated_at});const file='intake-'+crypto.createHash('sha256').update(r.id).digest('hex')+'.md';await atomicText(path.join(base,'documents/uploads',file),'# '+r.title+'\n\n'+r.content);}
  for(const [key,versions] of Object.entries(c.documentation?.artifacts||{})){const v=versions?.at?.(-1);if(v?.body)own.push({id:key,title:key,content:v.body,updatedAt:v.createdAt||project.updated_at,url:'/#project/'+project.id+'/documentation'});}
  const jobs=[['auto-pm',async()=>{
   const events=project.ragEvents||(await pool.query('SELECT id,at,actor,action,detail FROM pm_workspace.events WHERE project=$1 ORDER BY id',[project.id])).rows;
   for(const e of events)own.push({id:'event:'+e.id,title:e.action,updatedAt:e.at,url:'/#project/'+project.id+'/activity-log',content:JSON.stringify(e,null,2)});
   for(const source of Object.values(c.bootstrap?.approvedSources||{}))if(source.text)own.push({id:'approved:'+source.id,title:source.title||source.id,content:source.text,updatedAt:project.updated_at,url:'/#project/'+project.id});
   return own;
  }]];
  const trackerScope=project.trackerScope;
  const candidates=Object.entries(cfg).filter(([,b])=>b.enabled===true&&b.projectId===project.id);
  const op=trackerScope?trackerScope.trackerProjectId:c.openProject?.id||c.settings?.openProjectId;
  if(op&&!candidates.some(([,b])=>b.kind==='openproject'))candidates.push(['automatic-openproject',{enabled:true,kind:'openproject',projectId:project.id,externalId:String(op),aclMode:'project',includeAttachments:true}]);
  // Outline mapping must be explicit; a system-wide collection is never assumed.
  const outline=c.outlineCollection?.id||c.outline?.collectionId||c.outlineCollectionId;
  if(outline&&!candidates.some(([,b])=>b.kind==='outline'))candidates.push(['automatic-outline',{enabled:true,kind:'outline',projectId:project.id,externalId:String(outline),aclMode:'project',includeRevisions:false}]);
  for(const [key,b] of candidates){
   if(trackerScope&&b.kind==='openproject'){
    b.ambiguous=!op||String(b.externalId)!==String(op);
    b.workPackageIds=trackerScope.workPackageIds;
    continue;
   }
   if(!key.startsWith('automatic-'))continue;
   const owners=(await pool.query(b.kind==='openproject'?"SELECT id FROM pm_workspace.features WHERE COALESCE(content->'openProject'->>'id',content->'settings'->>'openProjectId')=$1":"SELECT id FROM pm_workspace.features WHERE COALESCE(content->'outlineCollection'->>'id',content->'outline'->>'collectionId',content->>'outlineCollectionId')=$1",[String(b.externalId)])).rows;
   if(owners.length!==1||owners[0].id!==project.id)b.ambiguous=true;
  }
  const grouped=new Map();for(const [key,b] of candidates){const source={git:'code',files:'uploads',database:'databases',autopm:'auto-pm',runner:'infrastructure',n8n:'infrastructure'}[b.kind]||b.kind;if(!SOURCES.includes(source)||source==='uploads'||source==='auto-pm')continue;if(b.aclMode!=='project')throw Error('Folder exports require a project ownership binding');if(!grouped.has(source))grouped.set(source,[]);grouped.get(source).push([key,b]);}
  for(const [source,entries] of grouped)jobs.push([source,async()=>{const records=[];for(const [key,b] of entries){if(b.ambiguous){await exportSource(base,source,[]);throw Error('Ambiguous source ownership quarantined');}const result=await connectors.scan({kind:b.kind,external_id:String(b.externalId),binding:key},{[key]:b},{check:async()=>{},db:pool});if(!result.complete)throw Error('Incomplete export; previous successful data retained');records.push(...result.records.map(r=>({...r,id:key+':'+r.id})));
   if(b.kind==='database'&&b.approvedViews){const {retrieve}=require('./intelligence/structured.cjs');for(const [viewName,view] of Object.entries(b.approvedViews)){const count=(await retrieve({binding:b,projectId:project.id,viewName,count:true}))[0]?.count;const rows=await retrieve({binding:b,projectId:project.id,viewName});if(count!==rows.length)throw Error('Incomplete approved database view export');for(const [i,row] of rows.entries())records.push({id:key+':'+viewName+':'+(row[view.keyColumn]??i),title:viewName,content:JSON.stringify(row,null,2),contentType:'database_record'});}}
  }return records;}]);
  for(const source of SOURCES)if(source!=='uploads'&&!jobs.some(([s])=>s===source))sources[source]={state:'not_connected'};
  for(const [source,run] of jobs){sources[source]={state:'exporting'};await save(sources);try{const records=await run();sources[source]={state:'success',files:await exportSource(base,source,records),finishedAt:new Date().toISOString()};}catch(e){const code=/Source HTTP (\d{3})/.exec(e.message)?.[0];sources[source]={state:'failed',error:e.message==='Ambiguous source ownership quarantined'?'Ambiguous project mapping. Unverified source copies quarantined.':(code?code+'. ':'')+'Export failed or incomplete. Previous successful files retained.'};}await save(sources);}
  sources.uploads={state:'preserved'};return sources;
 }
 async function atomicText(file,text){const temp=file+'.'+crypto.randomUUID()+'.tmp';await fs.writeFile(temp,text);await fs.rename(temp,file);}
 async function upload(project,{name,content}){if(typeof name!=='string'||name.length>180||path.basename(name)!==name||! /\.(md|txt|csv|json|yaml|yml|pdf|docx|xlsx|pptx)$/i.test(name)||typeof content!=='string'||content.length>7_000_000)throw Error('Upload a supported document smaller than 5 MB');const bytes=Buffer.from(content,'base64');if(bytes.length>5_000_000)throw Error('Upload exceeds 5 MB');const base=await folder(project),file=path.join(base,'documents/uploads',crypto.randomUUID()+'-'+name.replace(/[^a-zA-Z0-9._-]/g,'-'));const temporary=file+'.tmp';await fs.writeFile(temporary,bytes);await fs.rename(temporary,file);return {uploaded:true,name};}
 async function refresh(project,{force=false,reason='manual'}={}){
  if(active.has(project.id))return {alreadyRunning:true,projectId:project.id};
  const task=(async()=>{const db=await pool.connect();let locked=false,base,state;
   try{locked=(await db.query('SELECT pg_try_advisory_lock(hashtextextended($1,0)) AS locked',['folder-rag:'+project.id])).rows[0].locked;if(!locked)return;
    base=await folder(project);state={...await read(path.join(base,'.refresh.json'),{}),state:'collecting',reason,startedAt:new Date().toISOString(),sources:{}};const save=async(sources)=>{state.sources=sources;await atomic(path.join(base,'.refresh.json'),state);};await save({});
    state.sources=await collect(project,base,save);if(Object.values(state.sources).every(s=>s.state!=='failed'))state.lastDataRefresh=new Date().toISOString();state.state='indexing';await save(state.sources);
    const result=await bridge('/scoped/index',{projectId:project.id,force});state.indexedFiles=result.files;state.lastRagRefresh=new Date().toISOString();state.state=Object.values(state.sources).some(s=>s.state==='failed')?'partial':'success';delete state.error;
   }catch{if(state){state.state='failed';state.error='RAG refresh failed. Previous index retained; check service availability.';}}
   finally{if(base&&state){state.finishedAt=new Date().toISOString();if(reason==='scheduled')state.dailyDay=new Date(Date.now()+14400000).toISOString().slice(0,10);await atomic(path.join(base,'.refresh.json'),state);}if(locked)await db.query('SELECT pg_advisory_unlock(hashtextextended($1,0))',['folder-rag:'+project.id]);db.release();}
  })();active.set(project.id,task);task.catch(()=>{}).finally(()=>active.delete(project.id));return {queued:true,projectId:project.id};
 }
 async function scope(context,ids){const allowed=await projects(context);if(ids!==undefined){if(!Array.isArray(ids)||ids.length>1000)throw Error('Invalid project selection');ids.forEach(contracts.uuid);return allowed.filter(p=>ids.includes(p.id));}return allowed;}
 const conversationLocks=new Set();
 async function conversationDirectory(context){
  if(!context.actorId)throw Error('Sign in required for conversation history');
  const directory=path.join(root,'.enterprise-conversations',crypto.createHash('sha256').update(String(context.actorId)).digest('hex'));
  await fs.mkdir(directory,{recursive:true});return directory;
 }
 async function history(context,id){
  const directory=await conversationDirectory(context),allowed=new Set((await scope(context)).map(p=>p.id));
  const visible=entry=>entry&&entry.projectIds?.length&&entry.projectIds.every(projectId=>allowed.has(projectId))&&
   entry.turns.every(turn=>(turn.results||[]).every(hit=>allowed.has(hit.projectId)));
  if(id){contracts.uuid(id);const entry=await read(path.join(directory,id+'.json'),null);if(!visible(entry))throw Error('Conversation unavailable in your current project access');return entry;}
  const entries=[];for(const file of await fs.readdir(directory)){if(!/^[a-f0-9-]{36}\.json$/.test(file))continue;const entry=await read(path.join(directory,file),null);if(visible(entry))entries.push({id:entry.id,title:entry.title,updatedAt:entry.updatedAt,turnCount:entry.turns.length,projectIds:entry.projectIds});}
  return {conversations:entries.sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt))};
 }
 async function query(context,body,ask=false){
  if(!ask||!body.enterprise)return retrieve(context,body,ask);
  const directory=await conversationDirectory(context),id=body.conversationId||crypto.randomUUID();contracts.uuid(id);
  const lock=directory+'/'+id;if(conversationLocks.has(lock))throw Error('A reply is already in progress for this conversation');conversationLocks.add(lock);
  try{
   const question=contracts.text(body.query,4000);
   let entry;
   if(body.conversationId){entry=await history(context,id);if(body.projectIds&&[...body.projectIds].sort().join()!==[...entry.projectIds].sort().join())throw Error('Start a new conversation to change projects');}
   else{const selected=await scope(context,body.projectIds);if(!selected.length)throw Error('Select at least one accessible project');entry={id,title:question.slice(0,100),projectIds:selected.map(p=>p.id),turns:[]};}
   const previous=entry.turns.slice(-4).map(turn=>'User: '+turn.question+'\nAssistant: '+turn.answer).join('\n');
   const contextBudget=Math.max(0,3970-question.length);
   const prefix=previous&&contextBudget?('Previous conversation (context only):\n'+previous+'\n\n').slice(-contextBudget):'';
   const result=await retrieve(context,{query:(prefix+'Current question: '+question).slice(-4000),projectIds:entry.projectIds},true);
   const allowed=new Set((await scope(context)).map(p=>p.id));if(!entry.projectIds.every(projectId=>allowed.has(projectId))||result.results?.some(hit=>!allowed.has(hit.projectId)))throw Error('Project access changed. Start a new conversation.');
   entry.turns.push({question,answer:result.answer,results:result.results||[],at:new Date().toISOString()});entry.updatedAt=new Date().toISOString();
   await atomic(path.join(directory,id+'.json'),entry);return {...result,conversationId:id};
  }finally{conversationLocks.delete(lock);}
 }
 async function retrieve(context,body,ask=false){const q=contracts.text(body.query,4000),allowed=await scope(context,body.projectIds);if(!allowed.length)return {results:[],answer:ask?'No authorised project information is available.':undefined};
  const {scopedHits,filePrefix}=require('./source-context.cjs');
  const load=rows=>Promise.all(rows.map(async feature=>({feature,sources:intakeSources?await intakeSources(context,feature):[]})));
  const selected=allowed.map(p=>p.id);
  const initial=await load(allowed);
  const projectIds=[...new Set([...selected,...initial.flatMap(({sources})=>sources.filter(s=>s.file).map(s=>s.owner))])];
  const result=await bridge('/scoped/search',{query:q,projectIds});
  const scopeResults=async()=>{
   const current=await load(await scope(context,selected));
   return result.results.flatMap(hit=>{
    for(const {feature,sources} of current){
     if(hit.file?.startsWith(filePrefix)){
      const accepted=scopedHits([hit],sources.filter(source=>source.owner===hit.projectId),hit.projectId)[0];
      if(accepted)return [{...accepted,projectId:feature.id,projectName:feature.name}];
     }else if(hit.projectId===feature.id)return [{...hit,projectName:feature.name}];
    }
    return [];
   });
  };
  const hits=await scopeResults();
  const output={...result,results:hits,unindexedProjects:result.unindexedProjects?.filter(id=>selected.includes(id))};
  if(ask){
   output.answer=hits.length?(await bridge('/scoped/answer',{query:q,results:hits})).answer:
    'I could not find sufficient information in the indexed project documents.';
   if(JSON.stringify(hits)!==JSON.stringify(await scopeResults()))return {results:[],answer:'Project access or sources changed. Please search again.'};
  }
  return output;
 }

 async function settings(context,body){await admin(context);const previous=await config();if(!body)return {...previous,rebuildFields:['embeddingModel','chunkSize','chunkOverlap'],warning:'Rebuilding may take time and affect all projects. Original source files are preserved.'};
  if(body.action==='confirm-rebuild'){if(!rebuildAllowed)throw Error('Managed unattended service authority must be commissioned before a global rebuild');const token=confirmations.get(body.token);confirmations.delete(body.token);if(!token||token.actor!==context.actorId||require('./timeout-policy.cjs').expired('security.rebuildConfirmation',token.expires)||body.confirmation!=='REBUILD ALL PROJECTS')throw Error('Second explicit rebuild confirmation required');const file=path.join(root,'.rebuild.json');if((await read(file,{pending:[]})).pending.length)throw Error('A full rebuild is already running');const all=(await pool.query('SELECT id FROM pm_workspace.features')).rows;await atomic(path.join(root,'.config.json'),token.values);await atomic(file,{pending:all.map(p=>p.id),failed:[],startedAt:new Date().toISOString()});startRebuild();return {queued:all.length};}
  const values={...previous};for(const key of Object.keys(defaults()))if(Object.hasOwn(body,key))values[key]=body[key];
  for(const key of ['embeddingModel','answerModel'])if(typeof values[key]!=='string'||! /^[a-zA-Z0-9._:/-]{1,120}$/.test(values[key]))throw Error('Invalid local model');
  if(!Number.isInteger(values.chunkSize)||values.chunkSize<200||values.chunkSize>20000||!Number.isInteger(values.chunkOverlap)||values.chunkOverlap<0||values.chunkOverlap>50||!Number.isInteger(values.retrievalLimit)||values.retrievalLimit<1||values.retrievalLimit>30||!Number.isFinite(values.similarityThreshold)||values.similarityThreshold<0||values.similarityThreshold>1||!/^([01]\d|2[0-3]):[0-5]\d$/.test(values.dailyTime)||typeof values.enabled!=='boolean')throw Error('Invalid RAG parameters');
  const needs=body.action==='rebuild'||['embeddingModel','chunkSize','chunkOverlap'].some(k=>values[k]!==previous[k]);if(needs){if(body.confirm!==true)throw Error('Initial rebuild confirmation required');const token=crypto.randomUUID();confirmations.set(token,{actor:context.actorId,values,expires:require('./timeout-policy.cjs').expiry('security.rebuildConfirmation')});return {requiresSecondConfirmation:true,token,warning:'This rebuild may take time and affect all projects. Source files will be preserved.'};}
  await atomic(path.join(root,'.config.json'),values);return values;
 }
 function startRebuild(){if(!rebuildRunning)rebuildTask=drainRebuild().catch(()=>{});}
 async function drainRebuild(){if(rebuildRunning)return;rebuildRunning=true;try{const file=path.join(root,'.rebuild.json');let queue=await read(file,{pending:[],failed:[]});while(queue.pending.length){const id=queue.pending[0];await active.get(id);const p=(await pool.query('SELECT id,name,content,state,updated_at FROM pm_workspace.features WHERE id=$1',[id])).rows[0];if(p){await refresh(p,{force:true,reason:'rebuild'});await active.get(id);if((await status(p)).state==='failed')queue.failed.push(id);}queue.pending.shift();await atomic(file,queue);}}finally{rebuildRunning=false;}}
 async function tick(now=new Date()){if(busy)return;busy=true;try{await fs.mkdir(root,{recursive:true});startRebuild();const cfg=await config(),all=(await pool.query('SELECT id,name,content,state,updated_at FROM pm_workspace.features')).rows;for(const p of all){await folder(p);const state=await status(p);if(!state.running&&['collecting','indexing'].includes(state.state))await refresh(p,{reason:'recovery'});}if(!cfg.enabled)return;const uae=new Date(+now+14400000),day=uae.toISOString().slice(0,10),clock=uae.toISOString().slice(11,16);if(clock<cfg.dailyTime)return;for(const p of all){const state=await status(p);if(state.dailyDay===day||state.running)continue;await refresh(p,{reason:'scheduled'});}}finally{busy=false;}}
 function start(){void tick().catch(()=>{});timer=setInterval(()=>void tick().catch(()=>{}),30000);timer.unref();}
 return {folder,status,refresh,scope,query,history,settings,config,tick,start,upload,close:()=>clearInterval(timer),wait:async()=>{await rebuildTask;await Promise.allSettled([...active.values()]);},authorize,exportSource,nextRun};
}
module.exports={createService,SOURCES};
