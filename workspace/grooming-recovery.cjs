'use strict';
const action='Grooming recovery';
const retryDelays=[60000,180000,600000];
function transient(error){
 const message=[error?.code,error?.cause?.code,error?.message??error].join(' ');
 if(/permission|invalid transition|unauthorized|validation|budget|context limit|cancelled|AbortError|stopped by|user abort/i.test(message))return false;
 return /\b(ECONNRESET|ETIMEDOUT|EPIPE|EAI_AGAIN|ECONNREFUSED|UND_ERR_SOCKET|socket hang up|aborted|fetch failed|bad gateway|gateway timeout|service unavailable|connection reset|tracker request deadline exceeded|(?:OpenProject|HTTP) 50[234])\b/i.test(message);
}
async function safeRead(fn,{signal,sleep=ms=>new Promise(r=>setTimeout(r,ms))}={}){
 for(let i=0;;i++){
  signal?.throwIfAborted();
  try{return await fn();}catch(e){
   if(signal?.aborted||i===2||!transient(e))throw e;
   await sleep(250*2**i);
  }
 }
}
async function locked(pool,project,id,fn){
 const db=await pool.connect(),key='grooming-recovery:'+project+':'+id;
 try{
  await db.query('SELECT pg_advisory_lock(hashtextextended($1,0))',[key]);
  return await fn(db);
 }finally{
  try{await db.query('SELECT pg_advisory_unlock(hashtextextended($1,0))',[key]);db.release();}
  catch(e){db.release(e);}
 }
}
async function log(db,project,detail){
 await db.query("INSERT INTO pm_workspace.events(project,actor,action,detail) VALUES($1,'grooming',$2,$3)",[project,action,detail]);
}
async function recent(db,project,id,destination){
 return (await db.query(`SELECT detail,at FROM pm_workspace.events WHERE project=$1 AND action=$2
 AND detail->>'story'=$3 AND detail->>'destination'=$4 ORDER BY id DESC LIMIT 20`,[project,action,String(id),String(destination)])).rows;
}
function decision(body,result,history,now=Date.now()){
 const count=history.filter(e=>e.detail.phase==='retry'&&now-new Date(e.at).getTime()<86400000).length;
 const retry=result?.status==='Failed'&&!result.skipped&&transient(body.reason)&&count<retryDelays.length;
 return {story:body.work_package_id,destination:body.project_id,reference:body.result_id,
  version:result?.lock_version??body.lock_version,phase:retry?'pending':'hold',
  due:retry?now+retryDelays[count]:null};
}
async function report(pool,project,body,write){
 return locked(pool,project,body.work_package_id,async db=>{
  const history=await recent(db,project,body.work_package_id,body.project_id);
  const replay=history.find(e=>e.detail.reference===body.result_id);
  if(replay)return {story_id:body.work_package_id,lock_version:replay.detail.version,duplicate:true};
  let result;
  try{result=await write();}
  catch(e){
   await log(db,project,decision(body,null,history));
   throw e;
  }
  if(!result.skipped)await log(db,project,decision(body,result,history));
  return result;
 });
}
async function scan(pool,ready,evaluate){
 const {resolveOwner}=require('./feature-tracker-scope.cjs');
 for(const p of ready.projects){
  const destination=p.project_id;
  const {rows}=await pool.query(`SELECT DISTINCT ON (e.project,e.detail->>'story') e.project,e.detail
   FROM pm_workspace.events e JOIN pm_live.grooming_packages g ON g.wp_id::text=e.detail->>'story'
   WHERE e.action=$1 AND e.detail->>'destination'=$2 AND g.project_id=$3
   ORDER BY e.project,e.detail->>'story',e.id DESC`,[action,String(destination),destination]);
  p.held={};
  for(const {project,detail:d} of rows){
   const tracker=require('./planning-v2/publication.cjs').client({featureId:project});
   if(!p.work_package_ids.includes(d.story)||d.phase==='done')continue;
   if(d.phase==='hold'){
    const owner=await resolveOwner(pool,destination,d.story);
    if(owner?.id===project)p.held[d.story]=d.version;
    continue;
   }
   if(d.due>Date.now())continue;
   await locked(pool,project,d.story,async db=>{
    const history=await recent(db,project,d.story,destination),last=history[0]?.detail;
    if(last?.reference!==d.reference||last.phase!==d.phase)return;
    const attempts=history.filter(e=>e.detail.phase==='retry'&&Date.now()-new Date(e.at).getTime()<86400000).length;
    if(attempts>=retryDelays.length){await log(db,project,{...d,phase:'hold'});return;}
    await log(db,project,{...d,phase:'retry',due:Date.now()+retryDelays[attempts]});
    try{
    const checkAccess=async()=>{
     require('./project-control.cjs').check();
     const owner=await resolveOwner(db,destination,d.story);
     if(owner?.id!==project)throw Error('Grooming recovery ownership changed');
     require('./ux-delivery/readiness.cjs').assert(owner,d.story,'grooming');
    };
    await checkAccess();
    const path='/api/v3/work_packages/'+d.story;
    const w=await tracker('GET',path);
    if(w.lockVersion!==d.version||w._links.status.title!=='Failed'){
     await log(db,project,{...d,phase:'done'});return;
    }
    const notes=await require('./grooming-dependencies.cjs').collection(tracker,path+'/activities');
    if(require('./grooming-failure.cjs').latest(notes)?.reference!==d.reference){
     await log(db,project,{...d,phase:'hold'});return;
    }
     await require('./grooming-resume.cjs').resume({tracker,projectId:destination,storyId:d.story,
      expectedVersion:w.lockVersion,owned:true,checkAccess},{evaluate:id=>evaluate(project,id)});
     await log(db,project,{...d,phase:'done'});
    }catch(error){
     if(!transient(error))await log(db,project,{...d,phase:'hold'});
     throw error;
    }
   });
  }
 }
 return ready;
}
module.exports={safeRead,transient,decision,report,scan};
