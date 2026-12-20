'use strict';
const control=require('../project-control.cjs');
const design=require('./penpot-design.cjs');
const {randomUUID}=require('node:crypto');
const save=(...args)=>require('../journey.cjs').save(...args);
function queue(p,body,actor,user){
 const run=p.content.documentation,s=design.status(p),old=run?.designJob;
 if(body.prototype||body.resume&&old?.prototype){
  if(p.state!=='documentation'||!s.key)throw Error('Open the feature design package.');
  if(p.content.archived||run.stage!==4||old?.state==='queued'||run.uxDelivery?.ux?.applicability!=='required')throw Error('Check UX availability.');
  const {revision,missing}=require('./prototype.cjs').snapshot(p);
  if(missing.length||revision!==(body.resume?old.prototype:body.prototype))throw Error('Refresh the design package.');
  if(body.resume){
   if(old.id!==body.resume||!['failed','stopped'].includes(old.state))throw Error('Refresh the job.');
   return Object.assign(old,{state:'queued',actor,user,attempt:0,due:0});
  }
  if(old&&!old.prototype&&old.state!=='completed')throw Error('Complete the pending design job first.');
  return run.designJob={id:randomUUID(),actor,user,state:'queued',attempt:0,due:0,key:s.key,
   total:1,remaining:['Prototype'],prototype:revision,feedback:String(body.feedback||'').slice(0,2000)};
 }
 if(p.state!=='documentation'||p.content.archived||run?.stage!==4||run.uxDelivery?.ux?.applicability!=='required'||
    run.approved?.['ux/package']||!s.configured||!s.available)throw Error('Check UX scope and design availability.');
 if(old?.state==='queued')throw Error('Design generation is already scheduled.');
 if(body.packageMode!==undefined){
  if(!['all','missing'].includes(body.packageMode)||body.resume||body.draft||body.kind!==undefined||
     body.changes!==undefined||body.target!==undefined||!s.key||body.key!==s.key||run.status!=='in_review'||
     (old?.id??null)!==body.previousJob)throw Error('Reload the current design request.');
  const rebuild=body.packageMode==='all';
  const remaining=s.kinds.filter(k=>rebuild||!s.outputs[k]?.length);
  if(!remaining.length)throw Error('All views are already present.');
  const prepared=rebuild&&body.proposal?design.preparePackage(run,body.proposal):undefined;
  if(old?.exports?.length&&old.key&&s.kinds.includes(old.remaining?.[0])){
   const history=(run.penpotHistory??={})[old.key]??={};
   (history[old.remaining[0]]??=[]).push(old.exports);
  }
  return run.designJob={id:randomUUID(),actor,user,state:'queued',attempt:0,due:0,
   key:s.key,total:remaining.length,remaining,rebuild,
   ...(prepared?{prepared}:{})};
 }
 if(!body.resume&&!old?.prototype&&['failed','stopped'].includes(old?.state)&&old.key===s.key)
  throw Error('Use Resume generation to continue the existing request.');
 if(body.resume){
  if(old?.id!==body.resume||!['failed','stopped','needs_changes'].includes(old.state)||old.key&&old.key!==s.key)
   throw Error('Review the current UX revision before resuming.');
  if(old.state==='needs_changes'){
   // Legacy visual QA pauses already saved the current view.
   if(old.remaining.length&&s.outputs[old.remaining[0]]?.length)old.remaining.shift();
   delete old.revision;
   delete old.corrections;
   delete old.correctionTarget;
   old.refresh=false;
  }
  if(old.key){
   const pending=s.kinds.filter(k=>!s.outputs[k]?.length&&!old.remaining.includes(k));
   old.remaining.push(...pending);
   old.total=Math.max(old.total||0,old.remaining.length);
  }
  delete old.failure;
  return Object.assign(old,{state:'queued',actor,user,attempt:0,due:0});
 }
 const draft=body.draft===true;
 if(draft?run.status!=='generating':run.status!=='in_review'||!s.key||body.key!==s.key)
  throw Error('Reload the current UX brief.');
 const {kind,changes,base,baseTag,target}=body;
 if(target!==undefined&&(!Number.isInteger(target)||!changes))throw Error('Select a current screen.');
 if(kind!==undefined&&!s.kinds.includes(kind)||changes!==undefined&&(!kind||typeof changes!=='string'||!changes.trim()||changes.length>2000||
    !s.outputs[kind]?.[target??0]||s.outputs[kind][target??0].tag!==baseTag||s.outputs[kind][target??0].bundleHash!==base))
  throw Error('Review the selected design and describe the requested change.');
 // Fix issue should never restart unrelated work in a legacy paused package.
 if(changes&&!body.findingOnly&&old?.state==='needs_changes'&&old.key===s.key&&old.remaining[0]===kind){
  const next={id:randomUUID(),actor,user,state:'queued',attempt:0,due:0,key:s.key,
   remaining:old.remaining.slice(),total:old.remaining.length,rebuild:Boolean(old.rebuild),
   revision:{changes,base,baseTag,target}};
  return run.designJob=next;
 }
 return run.designJob={id:randomUUID(),actor,user,state:'queued',attempt:0,due:0,
  key:draft?null:s.key,total:kind?1:s.kinds.length,remaining:draft?s.kinds.slice():kind?[kind]:s.kinds.filter(k=>!s.outputs[k]?.length),
  refresh:Boolean(kind&&!changes),revision:changes?{changes,base,baseTag,target}:undefined};
}
async function step(db,p,progress,deps={}){
 const run=p.content.documentation,j=run.designJob,write=deps.save||save;
 const checkpoint=action=>write(db,p,j.actor,action,{job:j.id,remaining:j.remaining,attempt:j.attempt});
 if(j.state!=='queued'||j.due>Date.now())return;
 try{
  if(j.prototype){
   if(p.content.archived)throw Error('Archived feature');
   await require('./prototype.cjs').step(p,j,checkpoint,deps);
   j.remaining=[];j.state='completed';
   return await checkpoint('Saved unverified prototype');
  }
  if(p.content.archived||run.stage!==4||run.approved?.['ux/package'])throw Error('UX scope changed');
  if(!j.key){
   if(run.status==='generating')await (deps.draft||require('../documentation.cjs').continueDrafting)(db,p,{actor:j.actor},progress);
   if(run.status!=='in_review'||!design.status(p).key)throw Error('Check the UX brief');
   j.key=design.status(p).key;
  }else if(j.remaining.length){
   if(j.key!==design.status(p).key)throw Error('UX revision changed');
   const kind=j.remaining[0];
   // Discard queued legacy automatic edits, preserving explicit user edits.
   if(j.corrections){
    delete j.revision;
    delete j.corrections;
    delete j.correctionTarget;
    delete j.plan;
    delete j.authored;
    j.refresh=false;
   }
   const existing=design.status(p).outputs[kind]?.[j.revision?.target??0];
   // A crash after the export commit must not replay a revision.
   if(!existing||j.rebuild&&!j.revision&&existing.tag!==design.packageTag(j,kind)||j.revision&&existing.tag===j.revision.baseTag||j.refresh)
    await control.withSignal(AbortSignal.timeout(900000),()=>
     (deps.generate||design.generate)(db,p,{key:j.key,kind,...j.revision},j.actor,{job:j}));
   delete j.failure;
   delete j.revision;
   delete j.plan;
   delete j.exports;
   delete j.authored;
   delete j.reconnect;
   j.remaining.shift();
  }
  j.attempt=0;j.due=0;
  if(!j.remaining.length){
   delete j.prepared;
   j.state='completed';
  }
  await checkpoint(j.state==='completed'?'Completed UX design generation':'Saved UX generation progress');
 }catch(error){
  control.check();
  // Never commit partially mutated documents on provider failure.
  const latest=deps.reload?await deps.reload():(await db.query('SELECT * FROM pm_workspace.features WHERE id=$1',[p.id])).rows[0];
  const job=latest?.content.documentation?.designJob;
  if(job?.id!==j.id||job.state!=='queued')return;
  const category=error.code==='UX_CONTROL_INVALID'?'controls-or-coverage':
   /incomplete screen|incomplete path/.test(error.message)?'layout':
   /approved Functional requirements|selected platforms/.test(error.message)?'scope':
   /output limit|truncat|context length|token limit/i.test(error.message)?'model-limit':
   /penpot|editor/i.test(error.message)?'editor':
   /timeout|abort/i.test(error.name+' '+error.message)?'timeout':'provider';
  job.failure=error.uxHint||({
   'controls-or-coverage':'The generated controls or platform coverage need correction.',
   layout:'A generated layout is incomplete.',scope:'Check the selected platforms and Functional requirement IDs.',
   'model-limit':'The model reached its output limit.',editor:'The Penpot editor could not complete the export.',
   timeout:'The request timed out.',provider:'The design provider could not complete this view.'
  })[category];
  job.attempt++;
  job.reconnect=/abort|timeout|penpot|session|editor/i.test(error.name+' '+error.message);
  job.due=Date.now()+10000*2**job.attempt;
  if(job.attempt>=3||job.key&&job.key!==design.status(latest).key)job.state='failed';
  await write(db,latest,j.actor,job.state==='failed'?'UX generation needs review':'Retrying UX generation',
   {job:j.id,view:job.remaining[0],attempt:job.attempt,reason:error.name,category});
 }
}
async function stop(db,id,jobId,actor){
 const result=await db.query(`WITH stopped AS (
 UPDATE pm_workspace.features SET content=jsonb_set(content,'{documentation,designJob,state}','"stopped"'),
 version=version+1,updated_at=now() WHERE id=$1 AND content#>>'{documentation,designJob,state}'='queued'
 AND ($2::text IS NULL OR content#>>'{documentation,designJob,id}'=$2) RETURNING id)
 INSERT INTO pm_workspace.events(project,actor,action,detail) SELECT id,$3,'Stopped UX generation','{}' FROM stopped`,[id,jobId,actor]);
 return result.rowCount;
}
function start({pool,projectView,bindings,active,log}){
 const workers=new Map();
 let scanning=false;
 async function work(id,controller,parent){
  const db=await pool.connect();
  let locked=false,group=false;
  try{
   group=(await db.query('SELECT pg_try_advisory_lock(hashtextextended($1,29)) AS ok',[parent])).rows[0].ok;
   if(!group)return;
   locked=(await db.query('SELECT pg_try_advisory_lock(hashtextextended($1,10)) AS ok',[id])).rows[0].ok;
   if(!locked)return;
   const p=await projectView(db,id),job=p.content.documentation?.designJob;
   if(job?.state!=='queued'||job.due>Date.now()||(p.parent_project_id??id)!==parent)return;
   if(process.env.AUTO_PM_IAM_MODE==='enforce'){
    const grant=job.grant;
    const auth=require('../iam/runtime.cjs').sourceControl();
    if(!auth)return;
    const authorized=grant?.feature===id&&grant.workspace===p.workspace_id&&grant.parent===p.parent_project_id&&
     (await auth.query(`SELECT 1 FROM pm_workspace.users u
       JOIN iam.role_assignments a ON a.user_id=u.identity_id
       JOIN pm_workspace.features f ON f.id=$4 AND f.workspace_id=$5
       LEFT JOIN pm_workspace.projects parent ON parent.id=f.parent_project_id
       WHERE u.identity_id=$1 AND u.enabled AND u.lifecycle='active' AND u.authorization_version=$2
        AND a.id=$3 AND a.revoked_at IS NULL AND parent.archived_at IS NULL
        AND NOT (SELECT maintenance FROM iam.control_state WHERE id=1)`,
      [job.user,grant.version,grant.assignment,id,grant.workspace])).rowCount;
    if(!authorized){await stop(db,id,job.id,'system');return;}
   }
   const op={name:'uxdeliverydesign',startedAt:Date.now()};
   active.set(id,op);
   try{
    const profile=await bindings.profile(db,id);
    await bindings.local.run(profile,()=>require('../services.cjs').usingPromptActor(job.user||job.actor,
     ()=>control.withSignal(controller.signal,()=>step(db,p,q=>Object.assign(op,q)))));
   }finally{active.delete(id);}
  }finally{
   try{
    if(locked)await db.query('SELECT pg_advisory_unlock(hashtextextended($1,10))',[id]);
    if(group)await db.query('SELECT pg_advisory_unlock(hashtextextended($1,29))',[parent]);
   }
   catch(e){db.release(true);throw e;}
   db.release();
  }
 }
 setInterval(async()=>{
  if(scanning)return;
  scanning=true;
  try{
   const {rows}=await pool.query(`SELECT id,coalesce(parent_project_id,id) AS parent,
     content#>>'{documentation,designJob,id}' AS job,(content#>>'{documentation,designJob,due}')::bigint AS due
    FROM pm_workspace.features WHERE state='documentation' AND content#>>'{documentation,designJob,state}'='queued'
    ORDER BY updated_at`);
   for(const [id,worker] of workers){
    if(!rows.some(r=>r.id===id&&r.job===worker.job))worker.abort();
   }
   for(const {id,parent,job,due} of rows){
    if(workers.size>=3)break;
    if(due>Date.now()||workers.has(id)||active.has(id)||[...workers.values()].some(w=>w.parent===parent))continue;
    const controller=new AbortController();
    controller.job=job;controller.parent=parent;
    workers.set(id,controller);
    void require('../iam/context.cjs').storage.run({service:true},()=>
     require('../tracing.cjs').forProject(id,()=>control.run(id,()=>work(id,controller,parent))))
     .catch(log).finally(()=>workers.delete(id));
   }
  }catch(e){log(e);}finally{scanning=false;}
 },3000).unref();
 return id=>workers.get(id)?.abort();
}
module.exports={queue,step,start,stop};
