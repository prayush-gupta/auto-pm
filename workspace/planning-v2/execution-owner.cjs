'use strict';
const {randomUUID}=require('node:crypto');
const {requireWrite,lost}=require('./workflow-contract.cjs');
async function claim(db,id){
 const token=randomUUID();
 const row=(await db.query(`UPDATE pm_proposal.runs SET owner_token=$2,generation=generation+1,state='running',
 heartbeat_at=clock_timestamp(),lease_until=${require("./../timeout-policy.cjs").sqlExpiry("workspace.planning-v2.execution-owner.lease.1","clock_timestamp()")}
 WHERE id=$1 AND state<>'complete' AND (owner_token IS NULL OR coalesce(lease_until,'-infinity'::timestamptz)<clock_timestamp())
 AND NOT EXISTS(SELECT 1 FROM pm_workspace.lifecycle_operations o WHERE o.kind='planning-execute' AND o.input->>'planningRunId'=$1::text AND o.state='running' AND o.lease_until>clock_timestamp())
 AND NOT EXISTS(SELECT 1 FROM pm_workspace.execution_controls c WHERE c.project=pm_proposal.runs.project AND c.state IN ('paused','aborted'))
 RETURNING generation`,[id,token])).rows[0];
 if(!row){
  const control=(await db.query('SELECT c.state FROM pm_workspace.execution_controls c JOIN pm_proposal.runs r ON r.project=c.project WHERE r.id=$1',[id])).rows[0];
  if(['paused','aborted'].includes(control?.state))throw Object.assign(Error('Project execution is held. Resume explicitly before continuing.'),{code:'PROJECT_EXECUTION_HELD'});
  throw Object.assign(Error('Planning is already running or complete'),{code:'RUN_ALREADY_ACTIVE'});
 }
 return {id,token,generation:row.generation};
}
async function write(db,owner,set,values=[]){
 // Only internal constant SQL fragments are accepted by callers.
 return requireWrite(await db.query(`UPDATE pm_proposal.runs SET ${set}
 WHERE id=$1 AND owner_token=$2 AND generation=$3 AND lease_until>clock_timestamp()
 AND NOT EXISTS(SELECT 1 FROM pm_workspace.execution_controls c WHERE c.project=pm_proposal.runs.project AND c.state='aborted')
 AND NOT EXISTS(SELECT 1 FROM pm_workspace.lifecycle_operations o WHERE o.kind='planning-execute' AND o.input->>'planningRunId'=$1::text AND o.state='running'
 AND (o.owner_token IS DISTINCT FROM $2::uuid OR o.generation<>$3 OR o.lease_until<=clock_timestamp())) RETURNING *`,[owner.id,owner.token,owner.generation,...values]));
}
async function complete(db,owner,output,digest,progress){
 return requireWrite(await db.query(`WITH saved AS (
 UPDATE pm_proposal.runs r SET state='complete',output=$4,revision=$5,approval=NULL,progress=$6,owner_token=NULL,lease_until=NULL
 WHERE id=$1 AND owner_token=$2 AND generation=$3 AND lease_until>clock_timestamp()
 AND EXISTS(SELECT 1 FROM pm_workspace.lifecycle_operations o WHERE o.kind='planning-execute' AND o.input->>'planningRunId'=$1::text AND o.owner_token=$2 AND o.generation=$3 AND o.state='running' AND o.lease_until>clock_timestamp())
 AND NOT EXISTS(SELECT 1 FROM pm_workspace.execution_controls c WHERE c.project=r.project AND c.state='aborted') RETURNING r.*
 ), settled AS (
 UPDATE pm_workspace.lifecycle_operations o SET state='succeeded',result=$6,owner_token=NULL,lease_until=NULL
 FROM saved WHERE o.kind='planning-execute' AND o.input->>'planningRunId'=saved.id::text
 AND o.owner_token=$2 AND o.generation=$3 AND o.state='running' RETURNING o.id
 ) SELECT * FROM saved`,[owner.id,owner.token,owner.generation,output,digest,progress]));
}
async function heartbeat(db,owner){return write(db,owner,`heartbeat_at=clock_timestamp(),lease_until=${require('../timeout-policy.cjs').sqlExpiry('workspace.planning-v2.execution-owner.lease.1')}`);}
async function fail(db,owner,error){
 const detail=require('./workflow-contract.cjs').errorDetail(error,owner.id);
 return requireWrite(await db.query(`WITH saved AS (
 UPDATE pm_proposal.runs r SET state=CASE WHEN $4='CORRECTION_ATTEMPTS_EXHAUSTED' THEN 'blocked' ELSE 'failed' END,
 progress=$5,owner_token=NULL,lease_until=NULL
 WHERE id=$1 AND owner_token=$2 AND generation=$3 AND lease_until>clock_timestamp()
 AND EXISTS(SELECT 1 FROM pm_workspace.lifecycle_operations o WHERE o.kind='planning-execute' AND o.input->>'planningRunId'=$1::text AND o.owner_token=$2 AND o.generation=$3 AND o.state='running' AND o.lease_until>clock_timestamp())
 AND NOT EXISTS(SELECT 1 FROM pm_workspace.execution_controls c WHERE c.project=r.project AND c.state='aborted') RETURNING r.*
 ), settled AS (
 UPDATE pm_workspace.lifecycle_operations o SET state='failed',result=$5,owner_token=NULL,lease_until=NULL
 FROM saved WHERE o.kind='planning-execute' AND o.input->>'planningRunId'=saved.id::text
 AND o.owner_token=$2 AND o.generation=$3 AND o.state='running' RETURNING o.id
 ) SELECT * FROM saved`,[owner.id,owner.token,owner.generation,error.code||null,detail]));
}
async function assert(db,owner){if(!(await db.query('SELECT 1 FROM pm_proposal.runs WHERE id=$1 AND owner_token=$2 AND generation=$3 AND lease_until>clock_timestamp()',[owner.id,owner.token,owner.generation])).rowCount)throw lost();}
async function revision(db,owner,output,snapshot){
 await assert(db,owner);
 const digest=require('../planning-modes.cjs').hash(output);
 return (await db.query(`INSERT INTO pm_proposal.revisions(id,run_id,digest,output,snapshot)
 SELECT $4,id,$5,$6,$7 FROM pm_proposal.runs WHERE id=$1 AND owner_token=$2 AND generation=$3 AND lease_until>clock_timestamp()
 ON CONFLICT(run_id,digest) DO NOTHING RETURNING id`,[owner.id,owner.token,owner.generation,randomUUID(),digest,output,snapshot])).rows[0]?.id||
 (await db.query('SELECT id FROM pm_proposal.revisions WHERE run_id=$1 AND digest=$2',[owner.id,digest])).rows[0]?.id;
}
module.exports={claim,write,complete,fail,heartbeat,assert,revision};
