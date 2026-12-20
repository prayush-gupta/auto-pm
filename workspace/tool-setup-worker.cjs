'use strict';

const {transaction}=require('./iam/transaction.cjs');
const {byId}=require('./tool-setup-manifest.cjs');
const lock="hashtextextended('autopm:installation-setup-worker',0)";
const message=error=>error.status===503?error.message:'Could not verify the installation step. Check Settings and retry.';
const serialize=JSON.stringify;

function create({pool,runtime}){
 let busy=false,active;

 async function update(db,job,steps,status,tool){
  await db.query('UPDATE iam.installation_setup_jobs SET steps=$2,status=$3 WHERE id=$1',[job.id,serialize(steps),status]);
  if(tool)await db.query('UPDATE iam.installation_setup SET service_status=service_status || $1::jsonb WHERE id',[serialize(tool)]);
 }

 async function cancel(db,id){
  const jobs=(await db.query(`SELECT * FROM iam.installation_setup_jobs
   WHERE status IN ('queued','running') AND ($1::uuid IS NULL OR id=$1) FOR UPDATE`,[id??null])).rows;
  for(const job of jobs){
   const steps=job.steps.map(step=>step.status==='queued'?{...step,status:'cancelled'}:step);
   const unstarted=Object.fromEntries(job.steps.filter(step=>step.status==='queued'&&!step.model)
    .map(step=>[step.toolId,{status:'not_configured',message:'Installation was cancelled before this step started.'}]));
   await db.query('UPDATE iam.installation_setup_jobs SET cancelled=true WHERE id=$1',[job.id]);
   await update(db,job,steps,job.status==='queued'?'cancelled':'running',unstarted);
  }
 }

 async function claim(){
  return transaction(pool,async db=>{
   await db.query('SELECT id FROM iam.installation_setup WHERE id FOR UPDATE');
   const job=(await db.query(`SELECT * FROM iam.installation_setup_jobs
    WHERE status IN ('queued','running') ORDER BY created_at LIMIT 1 FOR UPDATE`)).rows[0];
   if(!job)return null;
   const uncertain=job.steps.findIndex(step=>step.status==='running');
   if(uncertain!==-1)return {job,index:uncertain,reconcile:true};
   const index=job.cancelled?-1:job.steps.findIndex(step=>step.status==='queued');
   if(index===-1){
    const status=job.cancelled?'cancelled':job.steps.some(step=>step.status==='failed')?'failed':'succeeded';
    await update(db,job,job.steps,status);
    return null;
   }
   const step=job.steps[index];
   job.steps[index]={...step,status:'running',progressPercent:null};
   const status=step.mode==='connect'?'connecting':'installing';
   await update(db,job,job.steps,'running',step.model?null:{[step.toolId]:{status}});
   return {job,index,reconcile:false};
  });
 }

 async function settle({job,index},status,detail){
  const successfulModel=status==='ready'&&job.steps[index].model;
  const installed=successfulModel?await runtime.listModels(undefined,active.controller.signal):null;
  const settingsChanged=await transaction(pool,async db=>{
   await db.query('SELECT id FROM iam.installation_setup WHERE id FOR UPDATE');
   const current=(await db.query('SELECT * FROM iam.installation_setup_jobs WHERE id=$1 FOR UPDATE',[job.id])).rows[0];
   if(current.cancelled){
    current.steps[index]={...current.steps[index],status:'cancelled',progressPercent:null};
    const tool=current.steps[index];
    await update(db,current,current.steps,'cancelled',tool.model?null:{[tool.toolId]:{status:'not_configured'}});
    return false;
   }
   const step={...current.steps[index],status,message:detail,progressPercent:status==='ready'?100:null};
   current.steps[index]=step;
   const pending=current.steps.some(item=>item.status==='queued');
   const state=status==='needs_reconciliation'&&!current.cancelled?'needs_reconciliation':
    pending?'running':current.cancelled?'cancelled':current.steps.every(item=>item.status==='ready')?'succeeded':'failed';
   const toolStatus=status==='needs_reconciliation'?'failed':status;
   await update(db,current,current.steps,state,step.model?null:{[step.toolId]:{status:toolStatus,message:detail}});
   if(installed){
    await db.query('UPDATE iam.installation_setup SET installed_models=$1 WHERE id',[serialize(installed)]);
    const defaults=step.role==='assistant'?{chatModel:step.model,chatKeyId:null}:step.role==='embedding'?{embedModel:step.model}:null;
    if(defaults){
     await db.query('UPDATE pm_workspace.app_config SET settings=settings || $1::jsonb WHERE id=1',[defaults]);
     return true;
    }
   }
   return false;
  });
  if(settingsChanged)await require('./runtime.cjs').load(pool);
 }

 async function runOne(){
  if(busy){
   // Check committed cancellation from any replica without racing a rolled-back request.
   const run=active;
   if(!run||run.checking||run.controller.signal.aborted)return;
   run.checking=true;
   try{
    const {rows}=await pool.query('SELECT cancelled FROM iam.installation_setup_jobs WHERE id=$1',[run.id]);
    if(rows[0]?.cancelled)run.controller.abort();
   }finally{run.checking=false;}
   return;
  }
  busy=true;
  let session,held=false;
  try{
   session=await pool.connect();
   held=(await session.query('SELECT pg_try_advisory_lock('+lock+') AS held')).rows[0].held;
   if(!held)return;
   const claimResult=await claim();
   if(!claimResult)return;
   const {job,index,reconcile}=claimResult;
   const step=job.steps[index];
   if(job.cancelled)return await settle(claimResult,'cancelled');
   active={id:job.id,controller:new AbortController()};
   // Managed actions probe before starting and use Compose --no-recreate.
   // Never replay an interrupted external connection operation.
   if(reconcile&&step.mode!=='self_host'){
    try{await runtime.probe(step,active.controller.signal);}catch{
     return await settle(claimResult,'needs_reconciliation','The previous attempt was interrupted. Verify the service or retry to reconcile it.');
    }
    return await settle(claimResult,'ready');
   }
   const dependencies=step.mode==='connect'?[]:step.model?['ollama']:byId.get(step.toolId).dependencies;
   const missing=job.steps.find(item=>dependencies.includes(item.toolId)&&item.status!=='ready'&&!item.model);
   if(missing){
    await settle(claimResult,'failed','Complete '+byId.get(missing.toolId).name+' and retry.');
    return;
   }
   try{
    await runtime.execute(step,async progress=>{
     await pool.query(`UPDATE iam.installation_setup_jobs SET steps=jsonb_set(steps,$2,to_jsonb($3::integer))
      WHERE id=$1 AND status='running'`,[job.id,[String(index),'progressPercent'],progress]);
    },active.controller.signal);
   }catch(error){
    await settle(claimResult,'failed',message(error));
    return;
   }
   await settle(claimResult,'ready');
  }finally{
   active=null;
   try{if(held)await session.query('SELECT pg_advisory_unlock('+lock+')');}
   finally{session?.release();busy=false;}
  }
 }

 return {cancel,runOne};
}

module.exports={create};
