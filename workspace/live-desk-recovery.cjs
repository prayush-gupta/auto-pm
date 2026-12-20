const {ingest}=require('./live-desk.cjs');
async function reconcile(pool,authorityPool=pool){
 // Existing lifecycle rows remain authoritative. An observation timeout is uncertainty, never success.
 const candidates=(await pool.query(`SELECT a.*,e.execution_id,e.source FROM pm_live.activities a JOIN LATERAL
 (SELECT execution_id,source FROM pm_live.events WHERE project_id=a.project_id AND activity_id=a.activity_id ORDER BY id DESC LIMIT 1) e ON true
 WHERE a.status IN ('active','queued') AND a.updated_at<now()-interval '10 minutes' ORDER BY a.updated_at LIMIT 100`)).rows;
 let count=0;
 for(const a of candidates){
  let state;
  if(a.source==='ollama'&&/^[a-f0-9-]{36}$/.test(a.execution_id||'')){
   const call=(await authorityPool.query("SELECT c.status,EXISTS(SELECT 1 FROM pm_planning.model_lanes l WHERE l.current_call_id=c.id AND l.state='owned' AND l.lease_until>clock_timestamp() AND coalesce(l.heartbeat_at,l.updated_at)>clock_timestamp()-($2 * interval '1 millisecond')) AS leased FROM pm_planning.llm_calls c WHERE c.id=$1",[a.execution_id,require('./timeout-policy.cjs').get('model.laneLease')??300000])).rows[0];
   if(call?.status==='running'&&call.leased)continue;state=call?.status==='succeeded'?'succeeded':call?.status==='failed'?'failed':undefined;
  }else if(/^[a-f0-9-]{36}$/.test(a.execution_id||''))state=(await pool.query('SELECT state FROM pm_workspace.lifecycle_operations WHERE project=$1 AND id=$2',[a.project_id,a.execution_id])).rows[0]?.state;
  if(state==='running')continue;
  const type=state==='succeeded'?(a.source==='ollama'?'model.output.completed':'execution.completed'):state==='failed'?'execution.failed':'execution.interrupted';
  await ingest(pool,{event_uid:`reconcile:${a.project_id}:${a.activity_id}:${a.revision}`,project_id:a.project_id,activity_id:a.activity_id,source:'reconciliation',type,execution_id:a.execution_id,payload:{summary:state==='succeeded'?'The workflow confirmed completion.':state==='failed'?'The workflow confirmed that work could not finish. Review recovery options.':'Recent progress could not be confirmed. Partial results remain available; verify the affected workflow before retrying.'}});count++;
 }
 return count;
}
module.exports={reconcile};
