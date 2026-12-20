'use strict';
const {createRepository}=require('./repository.cjs');
async function purge(pool,project){
 const repo=createRepository(pool);
 return repo.transaction(async db=>{
  await repo.lock(db,project,'retention');
  const policy=(await db.query('SELECT retention_days FROM pm_prompts.policy WHERE project_id=$1',[project])).rows[0]||{retention_days:90};
  // Only the authority's execution expiry can retire an unused Runner pin.
  // Missing legacy expiry metadata retains the configuration conservatively.
  await db.query("UPDATE pm_prompts.operations SET state='blocked',error_code='RUNNER_EXECUTION_EXPIRED' WHERE project_id=$1 AND key LIKE 'runner.%' AND provenance ? 'runnerExecutionId' AND state='queued' AND CASE WHEN jsonb_typeof(provenance->'runnerExpiresAt')='number' THEN (provenance->>'runnerExpiresAt')::numeric<=extract(epoch FROM now())*1000 ELSE false END",[project]);
  const planning=(await db.query("SELECT to_regclass('pm_proposal.runs') AS relation")).rows[0]?.relation;
  const retainedPlanning=planning?" AND NOT EXISTS(SELECT 1 FROM pm_proposal.runs pr WHERE pr.project=o.project_id AND pr.state NOT IN ('complete','blocked','failed') AND EXISTS(SELECT 1 FROM jsonb_each(COALESCE(pr.snapshot->'promptConfigurations','{}'::jsonb)) cfg WHERE cfg.value->>'operationId'=o.operation_id))":'';
  // Running and queued operations remain retained. Completed/blocked operations
  // age out before the corresponding revision can be purged.
  await db.query("DELETE FROM pm_prompts.operations o WHERE o.project_id=$1 AND o.state IN ('succeeded','blocked') AND o.created_at<now()-($2*interval '1 day') AND NOT EXISTS(SELECT 1 FROM pm_prompts.operations child WHERE child.project_id=o.project_id AND child.predecessor_id=o.operation_id)"+retainedPlanning,[project,policy.retention_days]);
  const result=await db.query("UPDATE pm_prompts.revisions r SET instructions=NULL,purged_at=now() WHERE r.project_id=$1 AND r.instructions IS NOT NULL AND r.created_at<now()-($2*interval '1 day') AND NOT EXISTS(SELECT 1 FROM pm_prompts.heads h WHERE h.project_id=r.project_id AND h.key=r.key AND (h.active=r.revision OR h.draft=r.revision)) AND NOT EXISTS(SELECT 1 FROM pm_prompts.operations o WHERE o.project_id=r.project_id AND o.key=r.key AND o.configuration->>'origin'='project' AND o.configuration->>'revision'=r.revision::text)",[project,policy.retention_days]);
  if(result.rowCount)await repo.audit(db,project,'*','retention-worker','text_purged',{count:result.rowCount});
  return {purged:result.rowCount};
 });
}
async function purgeSystem(pool){
 const days=Number(process.env.AUTO_PM_PROMPT_HISTORY_DAYS||90);if(!Number.isSafeInteger(days)||days<1)throw Error('Invalid system prompt retention period.');
 const result=await pool.query("UPDATE pm_prompts.system_revisions r SET instructions=NULL,purged_at=now() WHERE r.instructions IS NOT NULL AND r.created_at<now()-($1*interval '1 day') AND NOT EXISTS(SELECT 1 FROM pm_prompts.system_heads h WHERE h.key=r.key AND (h.active=r.revision OR h.draft=r.revision)) AND NOT EXISTS(SELECT 1 FROM pm_prompts.heads h WHERE h.key=r.key AND h.system_revision=r.revision) AND NOT EXISTS(SELECT 1 FROM pm_prompts.operations o WHERE o.key=r.key AND o.configuration->>'origin'='system' AND o.configuration->>'revision'=r.revision::text)",[days]);
 if(result.rowCount)await pool.query('INSERT INTO pm_prompts.system_audit(key,actor,action,detail) VALUES($1,$2,$3,$4)',['*','retention-worker','text_purged',{count:result.rowCount}]);
 return {purged:result.rowCount};
}
async function setPolicy(pool,project,actor,input){
 const repo=createRepository(pool);return repo.transaction(async db=>{
  await repo.lock(db,project,'suite');
  const previous=(await db.query('SELECT * FROM pm_prompts.policy WHERE project_id=$1',[project])).rows[0]||{};
  const starts=input.startsPerHour??previous.starts_per_hour??5,daily=Number(input.dailyWallMs??previous.daily_wall_ms??14400000),days=input.retentionDays??previous.retention_days??90;
  const reservation=Number(input.suiteReservationMs??previous.suite_reservation_ms??600000);
  const revalidations=input.revalidationsPerHour??previous.revalidations_per_hour??1;
  if(!Number.isSafeInteger(revalidations)||revalidations<1||revalidations>5)throw Object.assign(Error('Revalidation requests per hour must be between 1 and 5.'),{status:400});
  if(!Number.isSafeInteger(starts)||starts<1||starts>100||!Number.isSafeInteger(daily)||daily<600000||daily>86400000||!Number.isSafeInteger(days)||days<1||days>3650||!Number.isSafeInteger(reservation)||reservation<60000||reservation>86400000)throw Object.assign(Error('Invalid prompt-test or retention policy.'),{status:400});
  await db.query('INSERT INTO pm_prompts.policy(project_id,starts_per_hour,daily_wall_ms,retention_days,suite_reservation_ms,revalidations_per_hour) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(project_id) DO UPDATE SET starts_per_hour=$2,daily_wall_ms=$3,retention_days=$4,suite_reservation_ms=$5,revalidations_per_hour=$6',[project,starts,daily,days,reservation,revalidations]);
  const policy={startsPerHour:starts,dailyWallMs:daily,retentionDays:days,suiteReservationMs:reservation,revalidationsPerHour:revalidations};
  await repo.audit(db,project,'*',actor,'policy_changed',policy);return {saved:true,...policy};
 });
}
module.exports={purge,purgeSystem,setPolicy};
