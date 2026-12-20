const {transaction,ingest,appendCommitted,LOCK}=require('./live-desk.cjs');
async function context(pool,projectId,actionId,{handler,checkpoint}){
 if(!['lifecycle','external','native'].includes(handler)||!checkpoint||Buffer.byteLength(JSON.stringify(checkpoint))>65536)throw Error('Invalid continuation checkpoint');
 return transaction(pool,async c=>{
  const a=(await c.query("SELECT status FROM pm_live.actions WHERE project_id=$1 AND id=$2 FOR UPDATE",[projectId,actionId])).rows[0];
  if(!a||a.status!=='open')throw Error('An open action is required');
  await c.query('INSERT INTO pm_live.action_context(project_id,action_id,handler,checkpoint) VALUES($1,$2,$3,$4) ON CONFLICT(project_id,action_id) DO UPDATE SET handler=$3,checkpoint=$4,updated_at=now()',[projectId,actionId,handler,checkpoint]);
 });
}
async function claim(pool,projectId,handler){return transaction(pool,async c=>{
 const row=(await c.query(`SELECT c.*,a.artifact_id,a.artifact_version,x.checkpoint FROM pm_live.commands c
 JOIN pm_live.actions a ON a.project_id=c.project_id AND a.id=c.action_id
 JOIN pm_live.action_context x ON x.project_id=c.project_id AND x.action_id=c.action_id
 WHERE c.project_id=$1 AND x.handler=$2 AND c.status='submitted' AND a.status='submitted'
 ORDER BY c.created_at FOR UPDATE OF c SKIP LOCKED LIMIT 1`,[projectId,handler])).rows[0];
 if(!row)return null;
 if(row.artifact_id&&row.kind==='approve'){
  const latest=(await c.query('SELECT max(version) AS version FROM pm_live.artifacts WHERE project_id=$1 AND id=$2',[projectId,row.artifact_id])).rows[0].version;
  if(latest!==row.artifact_version){await c.query("UPDATE pm_live.commands SET status='failed',outcome=$3 WHERE project_id=$1 AND id=$2",[projectId,row.id,{summary:'The reviewed version changed.'}]);await c.query("UPDATE pm_live.actions SET status='superseded' WHERE project_id=$1 AND id=$2",[projectId,row.action_id]);return null;}
 }
 await c.query(`UPDATE pm_live.commands SET status='applying',attempt=attempt+1,lease_until=${require("./timeout-policy.cjs").sqlExpiry("workspace.live-desk-commands.lease.1","now()")},updated_at=now() WHERE project_id=$1 AND id=$2`,[projectId,row.id]);
 await c.query("UPDATE pm_live.actions SET status='applying',updated_at=now() WHERE project_id=$1 AND id=$2",[projectId,row.action_id]);return row;
});}
async function outcome(pool,projectId,id,{success,summary,confirmed=false}){
 if(typeof success!=='boolean'||confirmed!==true)throw Error('Confirmed application outcome required');
 return transaction(pool,async c=>{
  await c.query('SELECT pg_advisory_xact_lock($1)',[LOCK]);
  const row=(await c.query('SELECT * FROM pm_live.commands WHERE project_id=$1 AND id=$2 FOR UPDATE',[projectId,id])).rows[0];
  if(!row)throw Error('Unknown command');if(row.status=== (success?'completed':'failed'))return row;
  if(row.status!=='applying')throw Error('Command is not applying');
  const safe=require('./live-desk-contracts.cjs').safeText(summary);
  await c.query('UPDATE pm_live.commands SET status=$3,outcome=$4,lease_until=NULL,updated_at=now() WHERE project_id=$1 AND id=$2',[projectId,id,success?'completed':'failed',{...(row.outcome||{}),summary:safe}]);
  await c.query('UPDATE pm_live.actions SET status=$3,context=$4,updated_at=now() WHERE project_id=$1 AND id=$2 AND status<>\'superseded\'',[projectId,row.action_id,success?'resolved':'failed',safe]);
  if(success&&row.kind==='approve'&&row.payload.artifact_id)await c.query('INSERT INTO pm_live.artifact_approvals(project_id,id,version,command_id,decision,actor) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING',[projectId,row.payload.artifact_id,row.payload.artifact_version,id,'approved',row.actor]);
  const action=(await c.query('SELECT activity_id FROM pm_live.actions WHERE project_id=$1 AND id=$2',[projectId,row.action_id])).rows[0];
  if(action)await appendCommitted(c,require('./live-desk-contracts.cjs').validate({event_uid:'command-outcome:'+id,project_id:projectId,activity_id:action.activity_id,source:'commands',type:success?(row.kind==='answer'?'clarification.answered':['approve','reject','request_changes'].includes(row.kind)?'approval.resolved':'command.completed'):'command.failed',payload:{summary:safe}}));
  return {id,status:success?'completed':'failed'};
 });
}
async function reconcile(pool){
 // Ambiguous external effects require explicit recovery, never blind resend after lease expiry.
 return pool.query(`WITH expired AS (UPDATE pm_live.commands SET status='failed',lease_until=NULL,outcome='{"summary":"Application was interrupted. Verify the authoritative workflow before retrying."}',updated_at=now() WHERE status='applying' AND lease_until<now() RETURNING project_id,action_id)
 UPDATE pm_live.actions a SET status='failed',context='Application was interrupted. Verify the authoritative workflow before retrying.',updated_at=now() FROM expired e WHERE a.project_id=e.project_id AND a.id=e.action_id AND a.status='applying'`);
}
module.exports={context,claim,outcome,reconcile};
// Explicit retries reuse immutable decision payloads and the native adapters' verified receipts.
async function retry(pool,projectId,body,actor){
 if(!/^[-\w]{1,200}$/.test(body.id||''))throw Error('Invalid retry identity');
 return transaction(pool,async c=>{
  await c.query('SELECT pg_advisory_xact_lock($1)',[LOCK]);
  const existing=(await c.query('SELECT * FROM pm_live.commands WHERE project_id=$1 AND id=$2',[projectId,body.id])).rows[0];
  if(existing){if(existing.payload.retry_of!==body.failed_command_id||existing.actor!==actor)throw Error('Retry identity conflict');return existing;}
  const original=(await c.query(`SELECT c.*,a.status AS action_status,x.handler FROM pm_live.commands c JOIN pm_live.actions a ON a.project_id=c.project_id AND a.id=c.action_id JOIN pm_live.action_context x ON x.project_id=c.project_id AND x.action_id=c.action_id WHERE c.project_id=$1 AND c.id=$2 FOR UPDATE OF c,a`,[projectId,body.failed_command_id])).rows[0];
  if(!original||original.status!=='failed'||original.action_status!=='failed'||original.handler!=='native'||original.actor!==actor)throw Error('This application cannot be retried safely from the desk');
  await require('./task-retry-guard.cjs').check(c,projectId,original.action_id);
  const row=(await c.query(`INSERT INTO pm_live.commands(project_id,id,action_id,expected_revision,actor,kind,payload) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING *`,[projectId,body.id,original.action_id,original.expected_revision,actor,original.kind,{...original.payload,retry_of:original.id}])).rows[0];
  await c.query("UPDATE pm_live.actions SET status='submitted',updated_at=now() WHERE project_id=$1 AND id=$2",[projectId,original.action_id]);return row;
 });
}
module.exports.retry=retry;
