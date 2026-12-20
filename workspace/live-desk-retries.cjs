const desk=require('./live-desk.cjs'),commands=require('./live-desk-commands.cjs');
async function sync(pool,projectId){
 const retired=(await pool.query(`UPDATE pm_live.actions a SET status=CASE WHEN t.status='approved' THEN 'resolved' ELSE 'superseded' END,updated_at=now()
  FROM pm_live.action_context x JOIN pm_planning.bootstrap_attempts t ON t.id::text=x.checkpoint->>'attempt_id'
  JOIN pm_planning.bootstrap_runs r ON r.id=t.run_id JOIN pm_workspace.features p ON p.id=r.project_id
  WHERE a.project_id=$1 AND x.project_id=a.project_id AND x.action_id=a.id AND a.status='open'
  AND x.checkpoint->>'kind'='bootstrap_retry' AND r.project_id=a.project_id
  AND (t.status<>'failed' OR t.error->>'reset'='true' OR r.id::text IS DISTINCT FROM p.content->'bootstrap'->>'runId'
   OR EXISTS(SELECT 1 FROM pm_planning.bootstrap_attempts later WHERE later.run_id=t.run_id AND later.stage=t.stage AND later.attempt>t.attempt))
  RETURNING a.id,a.activity_id,t.status AS stage_status`,[projectId])).rows;
 for(const action of retired)await desk.ingest(pool,{event_uid:'retry-retired:'+action.id,project_id:projectId,activity_id:action.activity_id,source:'bootstrap',type:action.stage_status==='approved'?'execution.completed':'execution.cancelled',payload:{summary:action.stage_status==='approved'?'This stage was subsequently approved. The old retry is no longer needed.':'This failed attempt was superseded or reset. Continue from the current saved stage.'}});
 const rows=(await pool.query(`SELECT a.id FROM pm_planning.bootstrap_attempts a JOIN pm_planning.bootstrap_runs r ON r.id=a.run_id JOIN pm_workspace.features p ON p.id=r.project_id
 WHERE r.project_id=$1 AND r.id::text=p.content->'bootstrap'->>'runId' AND a.status='failed' AND a.error->>'reset' IS DISTINCT FROM 'true'
 AND NOT EXISTS(SELECT 1 FROM pm_planning.bootstrap_attempts later WHERE later.run_id=a.run_id AND later.stage=a.stage AND later.attempt>a.attempt)
 AND NOT EXISTS(SELECT 1 FROM pm_workspace.lifecycle_operations o WHERE o.project=r.project_id AND o.kind='project-bootstrap' AND o.state IN ('queued','running')) ORDER BY a.created_at LIMIT 30`,[projectId])).rows;
 for(const r of rows){
  const c=await require('./bootstrap/state.cjs').candidate(pool,projectId,r.id),id='bootstrap-retry:'+c.id+':'+c.revision;
  await desk.ingest(pool,{event_uid:id,project_id:projectId,activity_id:'bootstrap-retry:'+c.id,source:'bootstrap',type:'execution.failed',run_id:c.run_id,payload:{action_id:id,question:'Retry '+c.stage.replaceAll('_',' ')+' from saved progress?',context:'This stage did not finish. Verify the current inputs before retrying. Completed stages are retained.',summary:'The stage needs recovery; its previous attempt is retained.'}});
  const action=(await pool.query('SELECT status FROM pm_live.actions WHERE project_id=$1 AND id=$2',[projectId,id])).rows[0];
  if(action.status==='open')await commands.context(pool,projectId,id,{handler:'native',checkpoint:{kind:'bootstrap_retry',attempt_id:c.id,revision:c.revision,run_id:c.run_id,stage:c.stage}});
 }
}
async function apply(pool,row,submit){
 if(!submit||row.kind!=='retry')throw Error('Retry dispatcher unavailable');
 const state=require('./bootstrap/state.cjs'),c=await state.candidate(pool,row.project_id,row.checkpoint.attempt_id);
 if(c.status!=='failed'||c.revision!==row.checkpoint.revision)throw Error('Failed stage changed');
 const current=(await pool.query("SELECT content->'bootstrap'->>'runId' AS run FROM pm_workspace.features WHERE id=$1",[row.project_id])).rows[0];if(current?.run!==c.run_id)throw Error('Project run changed');
 const newer=(await pool.query('SELECT 1 FROM pm_planning.bootstrap_attempts WHERE run_id=$1 AND stage=$2 AND attempt>$3',[c.run_id,c.stage,c.attempt])).rowCount;if(newer)throw Error('A newer attempt already exists');
 const running=(await pool.query("SELECT 1 FROM pm_workspace.lifecycle_operations WHERE project=$1 AND kind='project-bootstrap' AND state IN ('queued','running')",[row.project_id])).rowCount;if(running)throw Error('Work is already queued or running');
 const run=(await state.inspect(pool,row.project_id)).find(r=>r.id===c.run_id);
 const result=run.intake.automation==='document-driven'?await require('./bootstrap/automation.cjs').advance(pool,row.project_id,row.actor,c.run_id,submit,{retry:true}):await submit(row.project_id,row.actor,'project-bootstrap',row.id,{runId:c.run_id,stage:c.stage,resumeAttempt:c.id});
 const operationId=result?.operationId||result?.id;
 if(!operationId)throw Error('Retry dispatch did not return an execution identity');
 await pool.query(`UPDATE pm_live.commands SET outcome=$3,lease_until=${require("./timeout-policy.cjs").sqlExpiry("workspace.live-desk-retries.lease.1","now()")},updated_at=now() WHERE project_id=$1 AND id=$2 AND status='applying'`,[row.project_id,row.id,{operation_id:operationId,summary:'Retry scheduling confirmed. Waiting for the workflow outcome.'}]);
 await desk.ingest(pool,{event_uid:'retry-dispatched:'+row.id,project_id:row.project_id,activity_id:'bootstrap-retry:'+c.id,execution_id:operationId,source:'bootstrap',type:'execution.retrying',run_id:c.run_id,payload:{summary:'A retry was scheduled from saved context. Completion has not yet been confirmed.'}});
}
async function reconcile(pool){
 const rows=(await pool.query("SELECT c.*,o.state AS execution_state,o.started_at FROM pm_live.commands c LEFT JOIN pm_workspace.lifecycle_operations o ON o.project=c.project_id AND o.id::text=c.outcome->>'operation_id' WHERE c.status='applying' AND c.outcome ? 'operation_id' LIMIT 100")).rows;
 for(const row of rows){
  if(['queued','running'].includes(row.execution_state)){await pool.query(`UPDATE pm_live.commands SET lease_until=${require("./timeout-policy.cjs").sqlExpiry("workspace.live-desk-retries.lease.2","now()")} WHERE project_id=$1 AND id=$2`,[row.project_id,row.id]);continue;}
  const stage=(await pool.query('SELECT a.id,a.status FROM pm_planning.bootstrap_attempts a JOIN pm_planning.bootstrap_runs r ON r.id=a.run_id WHERE r.project_id=$1 AND a.operation_id=$2 ORDER BY a.created_at DESC LIMIT 1',[row.project_id,row.outcome.operation_id])).rows[0];
  const confirmed=row.execution_state==='succeeded'&&['approved','awaiting_approval'].includes(stage?.status);
  await commands.outcome(pool,row.project_id,row.id,{success:confirmed,confirmed:true,summary:confirmed?'The retry stage confirmed its result. Review any new decisions in the project.':stage?.status==='blocked'?'The retry is waiting for information. Answer the open project questions before continuing.':'The workflow did not confirm a completed stage. Verify the authoritative project state before trying again.'});
 }
}
module.exports={sync,apply,reconcile};
