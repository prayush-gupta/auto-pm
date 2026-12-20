'use strict';
const {snapshot,transaction}=require('./iam/transaction.cjs');
const {permitsResearchPoll}=require('./iam/policy.cjs');
const {policy}=require('./research-ledger.cjs');
const {managedEvidence,report}=require('./research-report.cjs');
const {randomUUID}=require('node:crypto');

// Only confirmed interactions can be claimed. No submission path exists here.
async function tick(pool,manager){
 const lease=randomUUID();
 const row=(await pool.query(`WITH candidate AS (
  SELECT project_id,investigation,round FROM iam.research_reservations
  WHERE poll_after<=now() AND settled_at IS NULL AND provider='research.gemini'
   AND actor IS NOT NULL AND outcome ? 'id'
  ORDER BY poll_after LIMIT 1 FOR UPDATE SKIP LOCKED)
 UPDATE iam.research_reservations r SET lease=$1,poll_after=now()+interval '90 seconds'
 FROM candidate c WHERE (r.project_id,r.investigation,r.round)=(c.project_id,c.investigation,c.round)
 RETURNING r.*`,[lease])).rows[0];
 if(!row)return false;
 const {feature_id:featureId,project_id:projectId,actor,investigation:id,connection_id:connectionId}=row;
 const key=[projectId,id,lease];
 const saved=row.contextual?(await pool.query(`SELECT version,job FROM iam.context_research
  WHERE project_id=$1 AND id=$2 AND actor=$3 AND feature_id IS NOT DISTINCT FROM $4`,[projectId,id,actor,featureId])).rows[0]:
  (await pool.query(`SELECT j AS job FROM pm_workspace.features f CROSS JOIN LATERAL
   jsonb_array_elements(f.content->'investigations') j WHERE f.id=$1 AND f.parent_project_id=$2 AND j->>'id'=$3`,[featureId,projectId,id])).rows[0];
 const run=saved?.job;
 if(!run||run.provider!==row.provider||run.connectionId!==connectionId||!['pending','submitting'].includes(run.status))return false;
 const {current}=await policy(pool,{projectId});
 const cancel=row.cancellation||Date.now()-Number(row.started_at)>=current.minutes*60000;
 const authorize=async(action,scope,db)=>{
  if(action!=='read'||scope.projectId!==projectId||(scope.featureId??null)!==featureId)return false;
  const state=await snapshot(db,actor,null);
  const active=await db.query(`SELECT 1 FROM pm_workspace.users u JOIN iam.provider_links l ON l.user_id=u.identity_id
   JOIN iam.integration_connections c ON c.project_id=$2 AND c.id=$3
   WHERE u.identity_id=$1 AND u.enabled AND l.enabled AND l.issuer=$4
    AND c.provider_id=$5 AND c.status='verified'`,[actor,projectId,connectionId,require('./iam/native.cjs').ISSUER,row.provider]);
  if(!active.rowCount)return false;
  const live=(await policy(db,scope)).current;
  return live.available.split(',').includes(row.provider)&&live.managedPolicy==='bounded-account'&&
   permitsResearchPoll(state,{workspaceId:scope.workspaceId,projectId:featureId})&&
   (await db.query('SELECT 1 FROM iam.research_reservations WHERE project_id=$1 AND investigation=$2 AND lease=$3 AND poll_after>now()',key)).rowCount===1;
 };
 const adapter=featureId?manager:manager.projectResearch(projectId);
 const response=await adapter.perform({featureId},connectionId,cancel&&!row.outcome.cancelSent?'cancel':'progress',
  {id:row.outcome.id},{authorize,signal:AbortSignal.timeout(30000)});
 const data=response.data;
 const confirmed=data?.id===row.outcome.id;
 const done=Boolean(confirmed)&&['completed','cancelled','failed'].includes(data.status);
 const outcome={...row.outcome};
 if(confirmed){
  outcome.usage=data.usage;
  if(cancel)outcome.cancelSent=true;
 }
 let result=null;
 if(done){
  const step=run.steps.at(-1);
  step.externalId=data.id;step.usage=data.usage;step.notes='Provider status: '+data.status;
  run.elapsed=Date.now()-run.started;
  run.status=outcome.status=data.status==='completed'?'complete':data.status;
  if(run.status==='complete'){
   const evidence=managedEvidence(run,data,current.excluded.toLowerCase().split(',').filter(Boolean));
   Object.assign(step,{claims:evidence.claims,unavailable:evidence.unavailable,notes:evidence.notes,ids:evidence.findings.map(r=>r.evidence_id)});
   run.reports.push(report(run));
  }
  const {steps,status,journal,reports,elapsed}=run;
  result={steps,status,journal,reports,elapsed};
 }
 await transaction(pool,async db=>{
  const update=await db.query(`UPDATE iam.research_reservations SET lease=null,outcome=$4,result=$5,
   settled_at=CASE WHEN $6 THEN now() END,poll_after=CASE WHEN NOT $6 THEN now()+interval '15 seconds' END
   WHERE project_id=$1 AND investigation=$2 AND lease=$3`,[...key,outcome,result,done]);
  if(update.rowCount&&done&&row.contextual){
   const changed=await db.query(`UPDATE iam.context_research SET job=$4,version=version+1,updated_at=now()
    WHERE id=$1 AND actor=$2 AND version=$3 AND project_id=$5`,[id,actor,saved.version,run,projectId]);
   if(!changed.rowCount)throw Error('Concurrent research edit');
  }
 });
 return true;
}
function start(pool,manager){
 let busy=false;
 const timer=setInterval(async()=>{
  if(busy)return;
  busy=true;
  try{await tick(pool,manager);}
  catch{console.warn('Research worker could not advance. Check migration and provider availability.');}
  finally{busy=false;}
 },3000);
 timer.unref();
 return timer;
}
module.exports={start,tick};
