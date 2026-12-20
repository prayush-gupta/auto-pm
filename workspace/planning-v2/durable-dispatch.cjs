'use strict';
const {randomUUID}=require('node:crypto');
async function enqueue(db,run,actor='planning'){
 const row=(await db.query(`INSERT INTO pm_workspace.lifecycle_operations(id,project,actor,kind,request_key,input)
 VALUES($1,$2,$3,'planning-execute',$4,$5)
 ON CONFLICT DO NOTHING RETURNING id`,[randomUUID(),run.project,actor,randomUUID(),{planningRunId:run.id}])).rows[0];
 return row?.id;
}
async function claim(db,run,owner){
 await enqueue(db,run);
 const result=await db.query(`UPDATE pm_workspace.lifecycle_operations SET state='running',owner_token=$2,generation=$3,
 started_at=clock_timestamp(),heartbeat_at=clock_timestamp(),lease_until=${require("./../timeout-policy.cjs").sqlExpiry("workspace.planning-v2.durable-dispatch.lease.1","clock_timestamp()")},attempts=attempts+1
 WHERE kind='planning-execute' AND input->>'planningRunId'=$1 AND state IN ('queued','running')
 AND (owner_token IS NULL OR coalesce(lease_until,'-infinity'::timestamptz)<clock_timestamp()) RETURNING id`,[run.id,owner.token,owner.generation]);
 if(result.rowCount!==1)throw require('./workflow-contract.cjs').lost();
 return result.rows[0].id;
}
async function heartbeat(db,owner){
 const result=await db.query(`UPDATE pm_workspace.lifecycle_operations SET heartbeat_at=clock_timestamp(),lease_until=${require("./../timeout-policy.cjs").sqlExpiry("workspace.planning-v2.durable-dispatch.lease.2","clock_timestamp()")}
 WHERE kind='planning-execute' AND input->>'planningRunId'=$1 AND owner_token=$2 AND generation=$3 AND state='running' AND lease_until>clock_timestamp()`,[owner.id,owner.token,owner.generation]);
 if(result.rowCount!==1)throw require('./workflow-contract.cjs').lost();
}
async function settle(db,owner,state,result){await db.query(`UPDATE pm_workspace.lifecycle_operations SET state=$4,result=$5,owner_token=NULL,lease_until=NULL
 WHERE kind='planning-execute' AND input->>'planningRunId'=$1 AND owner_token=$2 AND generation=$3 AND state='running'`,[owner.id,owner.token,owner.generation,state,result]);}
function worker(pool,execute,{context=fn=>fn(),intervalMs=2000,onError=()=>{}}={}){
 let active=false,closed=false,lastHeartbeatAt=Date.now(),lastPollAt=null,pollStartedAt=null,pollError=false,phase='starting';
 const status=()=>{
  const now=Date.now(),stale=now-lastHeartbeatAt>15000||(phase==='polling'&&now-pollStartedAt>15000);
  const state=closed?'stopped':stale?'stale':pollError?'unavailable':lastPollAt===null?'starting':'ready';
  return {state,ready:state==='ready',busy:phase==='executing',lastHeartbeatAt,lastPollAt};
 };
 const heartbeatTimer=setInterval(()=>{lastHeartbeatAt=Date.now();},5000);heartbeatTimer.unref();
 const tick=async()=>{if(active||closed)return;active=true;phase='polling';pollStartedAt=Date.now();try{await context(async()=>{
  const rows=(await pool.query(`SELECT r.id FROM pm_proposal.runs r JOIN pm_workspace.lifecycle_operations o ON o.input->>'planningRunId'=r.id::text
   WHERE o.kind='planning-execute' AND (o.state='queued' OR o.state='running' AND coalesce(o.lease_until,'-infinity'::timestamptz)<clock_timestamp())
   AND r.state<>'complete' AND NOT EXISTS(SELECT 1 FROM pm_workspace.execution_controls c WHERE c.project=r.project AND c.state IN ('paused','aborted'))
   ORDER BY o.dispatch_after LIMIT 1`)).rows;
  lastPollAt=Date.now();pollError=false;
  if(rows[0]){const db=await pool.connect();phase='executing';try{await execute(db,rows[0].id);}finally{db.release();}}
 });}catch(error){if(phase==='polling')pollError=true;if(!['RUN_ALREADY_ACTIVE','EXECUTION_SUPERSEDED'].includes(error.code))onError(error);}finally{active=false;phase='idle';}};
 const timer=setInterval(tick,intervalMs);timer.unref();void tick();
 const stop=()=>{closed=true;clearInterval(timer);clearInterval(heartbeatTimer);};
 stop.status=status;return stop;
}
function workerHealth(handle,enabled){
 const worker=enabled?(handle?.status()||{state:'starting',ready:false}):{state:'disabled',ready:false};
 return {ok:true,ready:worker.ready,worker};
}
module.exports={enqueue,claim,heartbeat,settle,worker,workerHealth};
