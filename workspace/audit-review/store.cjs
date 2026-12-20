'use strict';
const engine=require('./engine.cjs'),evidence=require('./evidence.cjs');
const {hash,transaction}=require('../planning-modes.cjs');
const {storage}=require('../iam/context.cjs');
const {redact}=require('../intelligence/contracts.cjs');
const control=require('../project-control.cjs');
const iam=require('../iam/runtime.cjs');
const week=7*86400000;
const active=new Map();
function publish(s){
 const r=s.run,old=s.last;
 if(old)(s.history??=[]).push(old);
 for(const f of r.findings){
  const prior=old?.findings.find(x=>x.id===f.id)||s.history?.findLast(report=>report.findings.some(x=>x.id===f.id))?.findings.find(x=>x.id===f.id);
  f.changed=!!prior&&prior.revision!==f.revision;
  f.status=prior&&!f.changed?prior.status:'open';
  if(prior?.link)f.link=prior.link;
 }
 r.resolved=(old?.findings||[]).filter(f=>!r.findings.some(x=>x.id===f.id)&&
  f.requirements.every(id=>{
   const checks=r.results.filter(x=>x.claim.feature+':'+x.claim.id===id);
   return checks.length&&checks.every(x=>x.status==='aligned');
  })).map(f=>f.id);
 s.last={id:r.id,finished:r.finished,findings:r.findings,resolved:r.resolved,limitations:r.limitations,scope:r.scope};
}
function view(s){
 const r=s.run;
 const results=(r?.results||[]).filter(r=>!r.comparison).map(({claim,status,examined})=>({id:claim.id,expected:claim.expected,status:examined?status:'not_examined'}));
 const pending=(r?.results||[]).filter(x=>x.category&&!x.examined).map(x=>({id:x.claim.id,category:x.category,evidence:x.rows.map(e=>e.id)}));
 return {pending,scope:s.scope,watch:s.watch,weekly:s.weekly,next:s.next,last:s.last?.finished,events:s.events||[],findings:r?.findings||[],resolved:r?.resolved||[],
  status:r?.status||'idle',reason:r?.reason,pass:engine.passes[r?.pass],cursor:r?.cursor,limits:r?.limits,calls:r?.calls,
  examined:results.filter(r=>r.status!=='not_examined').length,total:r?.pass>=3?r.results.filter(x=>!x.comparison).length:r?.claims.length,results,limitations:r?.limitations,
  graph:r?.graph,checkpoints:r?.checkpoints,reused:r?.reused};
}
function schedule(s,now){
 if(s.weekly&&s.next<=now&&(!s.run||s.run.status==='completed')){
  s.run=engine.start(s.scope,s.mode,s.limits,s.run,now);
  s.next=now+week;
 }
}
async function promote(db,feature,actor,f){
 const store=require('../recon-store.cjs'),key='review:'+hash([f.id,f.revision]);
 const source=r=>({sourceType:r.type,sourceId:r.wp||r.id,sourceHash:hash(r),verbatim:r.text||r.title||r.id});
 const shared=f.features.some(id=>id!==feature);
 const item=shared?{origin:'audit-review',type:'scoped_review',gapHash:hash([f.id,f.revision]),review:{id:f.id,revision:f.revision},reason:'Open the authorized Project audit to review evidence'}:{...f,review:{id:f.id,revision:f.revision},origin:'audit-review',type:f.category,gapHash:hash([f.id,f.revision]),a:source(f.evidence[0]),b:source(f.evidence.find(r=>r.type==='story')||f.evidence.at(-1))};
 delete item.status;delete item.changed;delete item.link;
 const report=await store.recordStructuredFindings(db,feature,key,actor,shared?[]:f.requirements,[item]);
 if(!report.findings.length)throw Error('Existing ignored decision requires review');
 return store.decideRecon(null,feature,{key,actor,findingId:report.findings[0].id,decision:'fix',rationale:shared?item.reason:f.action},db);
}
async function decide(s,body,actor,send){
 const f=s.last?.findings.find(x=>x.id===body.id&&x.revision===body.revision);
 if(!f||s.run.status!=='completed')throw Error('Refresh the completed audit');
 const action=body.action,reason=redact(String(body.reason||'').trim()).slice(0,1500);
 if(!['ignore','defer','restore','link','promote'].includes(action)||(['ignore','link'].includes(action)&&!reason))throw Error('Select a decision and provide the required reason or reference');
 s.events??=[];
 if(action==='promote'){
  const prior=s.events.find(e=>e.action===action&&e.id===f.id&&e.revision===f.revision);
  if(prior){f.link=prior.link;return;}
  f.link=(await send(f)).id;
 }else if(action==='link')f.link=reason;
 else f.status={ignore:'ignored',defer:'deferred',restore:'open'}[action];
 Object.assign(s.run.findings.find(x=>x.id===f.id),f);
 s.events.push({action,id:f.id,revision:f.revision,actor,reason,link:f.link,at:Date.now()});
}
function due(s){
 if(s.run?.status==='running')return new Date();
 if(s.run?.status!=='completed')return null;
 const next=Math.min(s.weekly?s.next:Infinity,s.watch?Date.now()+300000:Infinity);
 return Number.isFinite(next)?new Date(next):null;
}
async function revisions(pool,projects){
 const values=[];
 for(const p of projects.values()){
  const {content:c}=p;
  const events=(await pool.query(`SELECT max(id) AS event FROM pm_workspace.events
    WHERE project=$1 AND (action LIKE 'Blockers: %' OR action LIKE 'Source%')`,[p.id])).rows[0].event;
  const registry=(await pool.query('SELECT requirement_key,content_revision FROM pm_planning.requirement_registry WHERE project_id=$1 AND present ORDER BY requirement_key',[p.id])).rows;
  values.push([p.id,events,registry,c.documentation?.publishedVersions,c.approved,c.bootstrap?.manifest,c.bootstrap?.approvedSources,c.merges,c.merge,c.foundationExecution?.revision]);
 }
 return hash(values);
}
function changed(s,revision,now){
 if(!s.watch||s.run.status!=='completed'||s.observed===revision)return false;
 s.run=engine.start(s.scope,s.mode,s.limits,s.run,now);
 s.run.trigger='changed sources';
 return true;
}
async function command(pool,feature,actor,b){
 const auth=storage.getStore(),mode=b.mode;
 if(!auth?.context?.actorId||auth.request.scope.projectId!==feature||!['reconciliation','improvement'].includes(mode))throw Error('Managed Feature scope required');
 const db=await pool.connect();
 try{return await transaction(db,async()=>{
  const p=(await db.query('SELECT id,parent_project_id,content FROM pm_workspace.features WHERE id=$1',[feature])).rows[0];
  if(!p?.parent_project_id)throw Error('Feature unavailable');
  const model=evidence.localModel(p);
  if(b.action!=='status')await db.query('INSERT INTO iam.audit_reviews(feature,mode) VALUES($1,$2) ON CONFLICT DO NOTHING',[feature,mode]);
  const s=(await db.query('SELECT state FROM iam.audit_reviews WHERE feature=$1 AND mode=$2 FOR UPDATE',[feature,mode])).rows[0]?.state||{};
  if(s.scope){
   if(s.scope.project!==p.parent_project_id)throw Error('Audit ownership changed');
   for(const id of s.scope.features)if(id!==feature&&(await iam.auditAuthority(auth.context.actorId,id))?.parent_project_id!==p.parent_project_id)throw Error('Full review access is required');
  }
  if(b.action==='status')return {...view(s),model};
  if(b.action==='start'){
   const requestHash=hash([b.filter,b.projectWide,b.model,b.seconds,b.calls,b.weekly,b.watch]);
   if(s.key===b.key&&s.run){
    if(s.requestHash!==requestHash)throw Error('Audit request changed');
    return {...view(s),model};
   }
   if(!b.model||typeof b.key!=='string'||!/^[-a-f0-9]{36}$/.test(b.key)||!['rules',model].includes(b.model)||b.model!=='rules'&&!b.calls)throw Error('Select a local reviewer or rules');
   if(s.run&&s.run.status!=='completed')throw Error('Continue the saved audit first');
   const scope=b.projectWide===true?await iam.auditMembers(auth.context.actorId,p.parent_project_id):{features:[feature]};
   if(!scope.features.includes(feature))throw Error('Unknown review scope');
   if(s.scope&&hash(s.scope.features)!==hash(scope.features)){
    // Keep cross-Feature reports and their history out of subsequent narrower responses.
    (s.archives??=[]).push({last:s.last,history:s.history,events:s.events});
    delete s.history;delete s.events;delete s.last;delete s.run;
   }
   s.scope={project:p.parent_project_id,...scope,filter:String(b.filter||'').trim().slice(0,400)};
   s.mode=mode;s.key=b.key;s.requestHash=requestHash;s.actor=auth.context.actorId;s.limits={seconds:b.seconds,calls:b.calls,model:b.model};
   s.watch=b.watch===true;
   if(s.watch&&!s.scope.filter)throw Error('Choose a target for change-triggered reviews');
   s.weekly=b.weekly===true;s.next=s.weekly?Date.now()+week:null;
   s.run=engine.start(s.scope,mode,s.limits,s.run);
  }else if(b.action==='cancel'&&s.run?.status==='running')engine.pause(s.run,'Cancelled by reviewer','cancelled');
  else if(b.action==='resume'){engine.resume(s.run);s.actor=auth.context.actorId;}
  else if(b.action==='unschedule'){s.weekly=false;s.watch=false;s.next=null;}
  else if(b.action==='archive'&&['cancelled','partial'].includes(s.run?.status)){
   (s.archives??=[]).push({run:s.run,at:Date.now(),actor});
   delete s.run;s.watch=false;s.weekly=false;s.next=null;
  }
  else await decide(s,b,actor,f=>promote(db,feature,actor,f));
  await db.query('UPDATE iam.audit_reviews SET version=version+1,state=$3,due=$4 WHERE feature=$1 AND mode=$2',[feature,mode,s,due(s)]);
  if(b.action==='cancel')active.get(s.run.id)?.abort();
  return {...view(s),model};
 });}finally{db.release();}
}
async function tick(pool){
 const row=(await pool.query(`WITH job AS (SELECT feature,mode FROM iam.audit_reviews WHERE due<=now() ORDER BY due LIMIT 1 FOR UPDATE SKIP LOCKED)
  UPDATE iam.audit_reviews a SET due=now()+interval '2 minutes',version=version+1 FROM job
  WHERE a.feature=job.feature AND a.mode=job.mode RETURNING a.*`)).rows[0];
 if(!row)return;
 const {feature,mode,state:s}=row;
 schedule(s,Date.now());
 let r=s.run;
 let version=row.version;
 const controller=new AbortController();
 async function save(next){
  const updated=await pool.query('UPDATE iam.audit_reviews SET version=version+1,state=$4,due=$5 WHERE feature=$1 AND mode=$2 AND version=$3 RETURNING version',[feature,mode,version,s,next]);
  if(!updated.rowCount)throw Object.assign(Error('Lease superseded'),{code:'LEASE_SUPERSEDED'});
  version=updated.rows[0].version;
 }
 try{
  await control.run(feature,async()=>{
   const projects=new Map();
   for(const id of r.scope.features){
   const auth=await iam.auditAuthority(s.actor,id);
   if(!auth||auth.parent_project_id!==r.scope.project)throw Error('Scope changed');
   const p=(await pool.query("SELECT id,parent_project_id,content FROM pm_workspace.features WHERE id=$1 AND parent_project_id=$2",[id,auth.parent_project_id])).rows[0];
   if(auth.executorPolicy&&r.limits.model!=='rules'){
    require('../integrations/executor-policy.cjs').resolve(auth.executorPolicy,[],{connectionId:'native'},{model:r.limits.model});
   }
   p.repository_id=auth.repository_id;p.sharedGuidance=auth.guidance;
   p.auditConfig=hash([auth.executorPolicy,p.content.settings?.agentModels?.reviewer,p.content.settings?.executionSettings,p.sharedGuidance]);
   projects.set(id,p);
   }
   if(s.watch&&(r.status==='completed'||!r.observed)){
    const revision=await revisions(pool,projects);
    if(r.status==='completed'&&!changed(s,revision,Date.now()))return;
    r=s.run;r.observed=revision;
   }
   const config=hash([...projects.values()].map(p=>p.auditConfig));
   if(r.config&&r.config!==config)throw Error('Policy changed');
   r.config=config;
   active.set(r.id,controller);
   const signalFor=signal=>control.signal(AbortSignal.any([controller.signal,signal]));
   const check=async()=>{controller.signal.throwIfAborted();control.check();if(Date.now()>=r.deadline)throw Error('Deadline');};
   const io={now:Date.now,read:async()=>{r.acquisition??={feature:0,rows:[]};
     r.limitations??=[];
     const progress=r.acquisition,p=projects.get(r.scope.features[progress.feature]);
     await check();
     const data=await evidence.read(pool,p,check,progress.page);
     progress.rows.push(...data.rows);
     r.cursor=progress.rows.length;
     r.limitations.push(...data.limitations.map(x=>p.id+' - '+x));
     progress.page=data.next;
     if(!progress.page)progress.feature++;
     if(progress.feature<projects.size){
      await save(new Date(Date.now()+120000));
      return null;
     }
     delete r.acquisition;
     return progress.rows;},
    reserve:()=>save(new Date(Math.max(Date.now()+120000,r.deadline+1000))),
    investigate:(feature,input,signal)=>evidence.investigate(projects.get(feature),r.limits.model,input,signalFor(signal)),
    judge:(a,b,signal)=>evidence.judge(projects.get(a.feature),r.limits.model,a,b,signalFor(signal)),
    extract:(source,signal)=>evidence.extract(projects.get(source.feature),r.limits.model,source,signalFor(signal))};
   const until=Date.now()+1500;
   for(let i=0;i<500&&r.status==='running'&&Date.now()<until;i++){
    control.check();
    const pass=r.pass;
    await storage.run({service:true},()=>engine.step(r,io));
    if(r.pass!==pass&&r.status==='running')await save(new Date(Date.now()+120000));
   }
   if(r.status==='completed'){s.observed=r.observed;publish(s);}
  });
 }catch(error){
  if(r.status==='completed'){s.watch=false;s.weekly=false;s.next=null;}
  else{
   const visible=['Policy changed','Scope changed','Git page revision changed','Git authority changed','Git binding changed','Repository branch unavailable','Reviewer model changed'];
   engine.pause(r,Date.now()>=r.deadline?'Wall time exhausted':visible.includes(error.message)?error.message:'Review authorization, source freshness and local reviewer availability');
  }
 }
 active.delete(r.id);
 try{await save(due(s));}catch(error){if(error.code!=='LEASE_SUPERSEDED')throw error;}
}
module.exports={changed,command,tick,publish,view,schedule,decide};
