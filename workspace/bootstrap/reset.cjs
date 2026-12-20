'use strict';
const {randomUUID}=require('node:crypto');
const {transaction}=require('../planning-modes.cjs');
const {stages}=require('./state.cjs');
async function reset(pool,projectId,runId,stage,actor){
 if(!stages.includes(stage)||!actor)throw Error('Select a valid Foundation stage to reset.');
 const db=await pool.connect();
 const locks=[];
 try{
  for(const key of ['bootstrap-run:'+runId,'bootstrap-publication:'+projectId,'bootstrap-delivery:'+projectId,'publish-project:'+projectId]){
   const locked=(await db.query('SELECT pg_try_advisory_lock(hashtext($1)) AS ok',[key])).rows[0].ok;
   if(!locked)throw Error('Foundation is still running. Stop project execution or wait for it to finish before resetting.');
   locks.push(key);
  }
  if(require('../project-control.cjs').status(projectId).active>1)throw Error('Project work is still running. Stop project execution or wait for it to finish before resetting.');
  return await transaction(db,async()=>{
   const p=(await db.query('SELECT * FROM pm_workspace.features WHERE id=$1 FOR UPDATE',[projectId])).rows[0];
   const run=(await db.query('SELECT * FROM pm_planning.bootstrap_runs WHERE id=$1 AND project_id=$2 FOR UPDATE',[runId,projectId])).rows[0];
   if(!p||!run||p.content.bootstrap?.runId!==runId)throw Error('Reload the current project Foundation run before resetting.');
   // Lock queue rows against lifecycle claims before inspecting their state.
   const operations=(await db.query("SELECT id,state FROM pm_workspace.lifecycle_operations WHERE project=$1 AND kind='project-bootstrap' AND state IN ('queued','running') FOR UPDATE",[projectId])).rows;
   if(operations.some(o=>o.state==='running'))throw Error('Foundation is still running. Stop project execution or wait for it to finish before resetting.');
   const attempts=(await db.query('SELECT * FROM pm_planning.bootstrap_attempts WHERE run_id=$1 ORDER BY attempt DESC',[runId])).rows;
   for(const prior of stages.slice(0,stages.indexOf(stage))){
    const a=attempts.find(a=>a.stage===prior);
    if(a?.status!=='approved')throw Error('Complete earlier Foundation steps before resetting this step.');
    await require('./state.cjs').fresh(db,projectId,a.id);
   }
   const affected=stages.slice(stages.indexOf(stage)),at=new Date().toISOString();
   const detail={id:randomUUID(),runId,stage,stages:affected,at,actor};
   await db.query("UPDATE pm_workspace.lifecycle_operations SET state='failed',result=$2 WHERE id=ANY($1::uuid[])",[operations.map(o=>o.id),{code:'FOUNDATION_RESET',error:'Superseded by a Foundation reset.'}]);
   const artifacts=(await db.query('SELECT b.id,b.logical_id,b.content FROM pm_planning.bootstrap_artifacts b JOIN pm_planning.bootstrap_attempts a ON a.id=b.attempt_id WHERE a.run_id=$1 AND a.stage=ANY($2::text[])',[runId,affected])).rows;
   await db.query("UPDATE pm_planning.bootstrap_attempts SET status='failed',error=$3,progress=(progress-'deliveryDecision'-'deliveryDrafts'-'delivery')||jsonb_build_object('reset',$4::jsonb) WHERE run_id=$1 AND stage=ANY($2::text[])",[runId,affected,{reset:true,message:'Reset by '+actor+'. Ready to recreate this step.'},JSON.stringify(detail)]);
   const questions=attempts.filter(a=>affected.includes(a.stage)).flatMap(a=>a.progress?.questions||[]);
   await db.query("UPDATE pm_planning.blocker_questions SET state='superseded' WHERE project_id=$1 AND id=ANY($2::uuid[]) AND state IN ('open','partial','confirmed')",[projectId,questions]);
   await db.query("UPDATE pm_planning.bootstrap_attempts SET error=NULL WHERE run_id=$1 AND NOT(stage=ANY($2::text[])) AND error->>'phase'='automatic_progression'",[runId,affected]);
   // Step 5 owns the complete authoring queues, including roots created before
   // an epic-plan artifact was saved. Artifact-only traversal misses those roots.
   if(affected.includes('epic_planning'))await db.query(`UPDATE pm_proposal.runs
     SET snapshot=snapshot||jsonb_build_object('foundationReset',$2::text),
       state='failed',approval=NULL,progress=jsonb_build_object('stage','Reset — ready to recreate','reset',$3::jsonb)
     WHERE project=$1`,[projectId,at,JSON.stringify(detail)]);
   const bootstrap=p.content.bootstrap;
   for(const artifact of artifacts)delete bootstrap.approvedArtifacts?.[artifact.logical_id];
   for(const [title,source] of Object.entries(bootstrap.approvedSources||{}))if(affected.includes(source.bootstrapStage))delete bootstrap.approvedSources[title];
   if(affected.includes('architecture'))delete bootstrap.manifest;
   if(bootstrap.ready){bootstrap.previousReady=bootstrap.ready;delete bootstrap.ready;}
   if(affected.includes('epic_planning'))for(const binding of Object.values(bootstrap.workPackages||{}))binding.invalidatedAt=at;
   bootstrap.lastReset=detail;
   await db.query("UPDATE pm_planning.bootstrap_runs SET lifecycle=$2 WHERE id=$1",[runId,stage==='foundation_exit'?'foundation':'bootstrapping']);
   await require('../journey.cjs').save(db,p,actor,'Reset Foundation pipeline',detail);
   return {runId,stage,status:'reset',stages:affected};
  });
 }finally{
  try{for(const key of locks.reverse())await db.query('SELECT pg_advisory_unlock(hashtext($1))',[key]);}finally{db.release();}
 }
}
module.exports={reset};
