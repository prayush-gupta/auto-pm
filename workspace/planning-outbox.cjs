const {randomUUID}=require('node:crypto');
const {transaction}=require('./planning-modes.cjs');

async function enqueue(db,{operationId,projectId,topic,key,body}){
  const row=await db.query(`INSERT INTO pm_planning.event_outbox(id,operation_id,project_id,topic,event_key,body)
    VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT(event_key) DO NOTHING RETURNING id`,
  [randomUUID(),operationId,projectId,topic,key,body]);
  if(row.rowCount)return row.rows[0].id;
  const old=await db.query(`SELECT id FROM pm_planning.event_outbox WHERE event_key=$1 AND project_id=$2
    AND operation_id=$3 AND topic=$4 AND body=$5::jsonb`,[key,projectId,operationId,topic,body]);
  if(!old.rowCount)throw Error('Outbox identity conflicts with an existing event');
  return old.rows[0].id;
}

async function claimDelivery(pool,topics,eventKey=null,projectId=null){
  const allowed=['story_split_apply','grooming_reference_comment','grooming_reference_archive','grooming_reference_archive_link','story_create','story_created','story_groom','epic_create','tracker_effect','story_plan','recon_followup','blocker_registration','blocker_publication','blocker_release','blocker_answer_revision','blocker_retraction','blocker_evidence_changed'];
  if(!Array.isArray(topics)||!topics.length||topics.some(topic=>!allowed.includes(topic)))throw Error('Invalid outbox topics');
  if(topics.includes('story_groom')&&process.env.AUTO_PM_PLANNING_GROOMING!=='1')throw Error('Planning grooming delivery is disabled');
  if(eventKey!==null&&(topics.length!==1||topics[0]!=='story_groom'||
    typeof eventKey!=='string'||!/^story-groom:[a-f0-9-]{36}$/.test(eventKey)))throw Error('Invalid grooming event key');
  const db=await pool.connect();
  try{return await transaction(db,async()=>{
    await db.query(`UPDATE pm_planning.event_outbox SET status='failed',owner_token=NULL,lease_until=NULL
      WHERE status='sending' AND lease_until<=now() AND attempts>=8 AND topic=ANY($1)
      AND ($2::text IS NULL OR event_key=$2) AND ($3::uuid IS NULL OR project_id=$3)`,[topics,eventKey,projectId]);
    const {rows:[row]}=await db.query(`WITH candidate AS (
      SELECT id FROM pm_planning.event_outbox WHERE topic=ANY($1) AND attempts<8
        AND NOT EXISTS(SELECT 1 FROM pm_workspace.execution_controls held WHERE held.project=pm_planning.event_outbox.project_id AND held.state IN ('paused','aborted'))
        AND ((status='pending' AND next_attempt_at<=now()) OR (status='sending' AND lease_until<=now()))
        AND ($3::text IS NULL OR event_key=$3)
        AND ($4::uuid IS NULL OR project_id=$4)
      ORDER BY next_attempt_at,id FOR UPDATE SKIP LOCKED LIMIT 1)
      UPDATE pm_planning.event_outbox e SET status='sending',attempts=attempts+1,owner_token=$2,
      lease_until=${require('./timeout-policy.cjs').sqlExpiry('outbox.lease','now()')}
      FROM candidate c WHERE e.id=c.id RETURNING e.*`,[topics,randomUUID(),eventKey,projectId]);
    return row??null;
  });}finally{db.release();}
}

async function settleDelivery(pool,{id,token,outcome,nextAt,groomingResult},projectId=null){
  if(['groom_completed','groom_failed'].includes(outcome)){
    const expected=outcome==='groom_failed'?['failed']:['ready','needs_clarification'];
    if(groomingResult?.kind!=='stage_result'||groomingResult.stage!=='groom'||
      typeof groomingResult.run_id!=='string'||!groomingResult.run_id||
      !Number.isSafeInteger(groomingResult.attempt_number)||groomingResult.attempt_number<1||
      groomingResult.result_id!==groomingResult.run_id+':'+groomingResult.attempt_number||
      !expected.includes(groomingResult.outcome))throw Error('Invalid terminal grooming result');
    const result=await pool.query(`WITH settled AS (
      UPDATE pm_planning.event_outbox SET status=CASE WHEN $3='groom_completed' THEN 'sent' ELSE 'failed' END,
        owner_token=NULL,lease_until=NULL,sent_at=CASE WHEN $3='groom_completed' THEN now() END
      WHERE id=$1 AND owner_token=$2 AND status='sending' AND lease_until>now() AND topic='story_groom'
        AND ($5::uuid IS NULL OR project_id=$5)
        AND body->'workPackageId'=$4::jsonb->'work_package_id'
        AND body->'trackerProjectId'=$4::jsonb->'project_id'
      RETURNING project_id,operation_id,event_key
    )
    INSERT INTO pm_planning.audit_log(project_id,operation_id,actor_kind,actor_id,action,entity_type,entity_id,after,reason)
    SELECT project_id,operation_id,'system','wf-10',$3,'outbox_event',event_key,$4::jsonb,$4::jsonb->>'outcome'
    FROM settled`,[id,token,outcome,groomingResult,projectId]);
    if(!result.rowCount)throw Error('Outbox grooming claim expired or changed');
    return;
  }
  if(outcome==='skip_closed'){
    const result=await pool.query(`WITH settled AS (
      UPDATE pm_planning.event_outbox SET status='sent',owner_token=NULL,lease_until=NULL,sent_at=now()
      WHERE id=$1 AND owner_token=$2 AND status='sending' AND lease_until>now() AND topic='story_groom'
        AND ($3::uuid IS NULL OR project_id=$3)
      RETURNING project_id,operation_id,event_key,body
    )
    INSERT INTO pm_planning.audit_log(project_id,operation_id,actor_kind,actor_id,action,entity_type,entity_id,after,reason)
    SELECT project_id,operation_id,'system','wf-10','skip_grooming','outbox_event',event_key,body,'tracker_story_closed'
    FROM settled`,[id,token,projectId]);
    if(!result.rowCount)throw Error('Outbox grooming claim expired or changed');
    return;
  }
  if(!['delivered','retry','failed','defer'].includes(outcome))throw Error('Invalid outbox delivery outcome');
  const result=await pool.query(`UPDATE pm_planning.event_outbox SET
    status=CASE WHEN $3='delivered' THEN 'sent' WHEN $3='defer' THEN 'pending' WHEN $3='failed' OR attempts>=8 THEN 'failed' ELSE 'pending' END,
    owner_token=NULL,lease_until=NULL,sent_at=CASE WHEN $3='delivered' THEN now() END,
    attempts=CASE WHEN $3='defer' THEN greatest(0,attempts-1) ELSE attempts END,
    next_attempt_at=CASE WHEN $3='defer' THEN greatest(now()+interval '15 seconds',
      least(now()+interval '1 hour',coalesce($4::timestamptz,now()+interval '5 minutes')))
      ELSE now()+make_interval(secs=>least(600,power(2,attempts)::int)) END
    WHERE id=$1 AND owner_token=$2 AND status='sending' AND lease_until>now()
      AND (topic<>'story_groom' OR $3='defer') AND ($5::uuid IS NULL OR project_id=$5)`,[id,token,outcome,Number.isFinite(nextAt)?new Date(nextAt):null,projectId]);
  if(!result.rowCount)throw Error('Outbox delivery claim expired or changed');
}

async function recoverySweep(pool,projectId=null){
  const db=await pool.connect();
  try{return await transaction(db,async()=>{
    const expired=await db.query(`UPDATE pm_planning.operations SET
      status=CASE WHEN retry_count+1>=max_attempts THEN 'failed' ELSE 'needs_retry' END,
      finished_at=CASE WHEN retry_count+1>=max_attempts THEN now() ELSE NULL END,
      owner_token=NULL,lease_until=NULL,failure_reason='generation_lease_expired'
      WHERE kind='generate_story_plan' AND status='running' AND lease_until<=now() AND ($1::uuid IS NULL OR project_id=$1)`,[projectId]);
    const {rows:[summary]}=await db.query(`SELECT
      (SELECT count(*)::int FROM pm_planning.write_intents WHERE (state='uncertain' OR (state='sending' AND lease_until<=now())) AND ($1::uuid IS NULL OR project_id=$1)) AS "uncertainWrites",
      (SELECT count(*)::int FROM pm_planning.operations WHERE status='running' AND lease_until<=now() AND ($1::uuid IS NULL OR project_id=$1)) AS "staleOperations",
      (SELECT count(*)::int FROM pm_planning.model_lanes WHERE state='quarantined') AS "quarantinedLanes",
      (SELECT count(*)::int FROM pm_planning.event_outbox WHERE status='pending' AND next_attempt_at<=now() AND ($1::uuid IS NULL OR project_id=$1)) AS "dueDeliveries"`,[projectId]);
    return {...summary,expiredPlanningOperations:expired.rowCount};
  });}finally{db.release();}
}

async function renewDelivery(pool,id,token){
 const result=await pool.query(`UPDATE pm_planning.event_outbox SET lease_until=${require("./timeout-policy.cjs").sqlExpiry("workspace.planning-outbox.lease.4","now()")} WHERE id=$1 AND owner_token=$2 AND status='sending' AND lease_until>now()`,[id,token]);
 if(!result.rowCount)throw Error('Outbox delivery lease changed or expired');
}
module.exports={enqueue,claimDelivery,settleDelivery,recoverySweep,renewDelivery};
