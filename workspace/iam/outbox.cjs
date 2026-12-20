'use strict';
const {transaction}=require('./transaction.cjs');
const {intersect}=require('./gateway.cjs');
const {evaluate}=require('./policy.cjs');
const {append}=require('./audit.cjs');
// Bound by deployment configuration; callers cannot supply credential references
// or adapter names. Inputs are validated by each registered operation.
function queuedOperation({credentialRef,validate}) {
 if(typeof credentialRef!=='string'||!credentialRef||typeof validate!=='function')throw Error('Qualified operation required');
 return async({db,claims,resource,input,correlationId})=>{
  const safeInput=await validate(input);
  const row=(await db.query(`INSERT INTO iam.tool_outbox(execution_id,operation,resource_id,input,claims,credential_ref,correlation_id)
   VALUES($1,current_setting('iam.operation'),$2,$3,$4,$5,$6) RETURNING id`,
   [claims.executionId,resource.id,safeInput,claims,credentialRef,correlationId])).rows[0];
  return {status:'queued',operationId:row.id};
 };
}
function createWorker({pool,loadAuthority,resolveResource,resolveKey,adapters,resolveCredential,audit=append}) {
 const registry=new Map(Object.entries(adapters||{}));
 if(![loadAuthority,resolveResource,resolveKey,resolveCredential,audit].every(f=>typeof f==='function'))throw Error('Worker authority required');
 async function runOne(){
  const job=await transaction(pool,async db=>{
   const row=(await db.query("SELECT * FROM iam.tool_outbox WHERE status='queued' ORDER BY created_at,id FOR UPDATE SKIP LOCKED LIMIT 1")).rows[0];
   if(row)await db.query("UPDATE iam.tool_outbox SET status='dispatching' WHERE id=$1",[row.id]);return row;
  });
  if(!job)return null;
  let invoked=false;
  try{
   return await transaction(pool,async db=>{
    await db.query("SELECT pg_advisory_xact_lock_shared(hashtextextended('iam:administration',0))");
    await db.query('SELECT id FROM iam.execution_authorizations WHERE id=$1 FOR UPDATE',[job.execution_id]);
    const row=(await db.query('SELECT status FROM iam.tool_outbox WHERE id=$1 FOR UPDATE',[job.id])).rows[0];
    if(row?.status!=='dispatching')throw Error('Operation no longer dispatchable');
    const claims=job.claims,now=Math.floor(Date.now()/1000),key=await resolveKey(claims.kid);
    if(claims.exp<=now||!key||key.revoked||key.validUntil<=now)throw Error('Expired operation authority');
    const state=await loadAuthority(db,claims);
    if(state?.valid!==true)throw Error('Revoked execution authority');
    const resource=await resolveResource(db,{claims,operation:job.operation,resourceId:job.resource_id});
    if(resource?.id!==job.resource_id)throw Error('Resource unavailable');
    intersect(state.execution,claims,job.operation,resource.id);
    if(!evaluate(state.snapshot,{operation:job.operation,scope:state.execution,resource}).allowed)throw Error('Current identity denied');
    const adapter=registry.get(job.operation);
    if(typeof adapter!=='function')throw Error('Qualified adapter unavailable');
    const credential=await resolveCredential(job.credential_ref,{claims,operation:job.operation});
    if(!credential)throw Error('Credential unavailable');
    // Adapter contract: bounded transport, fixed origin, propagate cancellation,
    // and use operationId as native idempotency key where supported.
    invoked=true;
    const result=await adapter({claims,resource,input:job.input,credential,operationId:job.id,signal:require("./../timeout-policy.cjs").signal("workspace.iam.outbox.request.1",5000)});
    await audit(db,{actorId:claims.userId,serviceId:claims.serviceId,workspaceId:claims.workspaceId,projectId:claims.projectId,
     operation:job.operation,resource:resource.id,decision:'allowed',correlationId:job.correlation_id,payload:{status:'succeeded'}});
    await db.query("UPDATE iam.tool_outbox SET status='succeeded',result=$2,finished_at=now() WHERE id=$1",[job.id,JSON.stringify(result??null)]);
    return {id:job.id,status:'succeeded',result};
   });
  }catch{
   // A timeout/crash/commit failure after invocation has an unknown effect. Never
   // silently retry a potentially non-idempotent external mutation.
   const status=invoked?'uncertain':'denied';
   await transaction(pool,async db=>{
    await db.query("UPDATE iam.tool_outbox SET status=$2,error_code=$3,finished_at=now() WHERE id=$1 AND status='dispatching'",[job.id,status,invoked?'external_result_unverified':'authority_unavailable']);
    await audit(db,{actorId:job.claims.userId,serviceId:job.claims.serviceId,workspaceId:job.claims.workspaceId,projectId:job.claims.projectId,
     operation:job.operation,resource:job.resource_id,decision:status,correlationId:job.correlation_id,payload:{status}});
   });
   return {id:job.id,status};
  }
 }
 // Run only after exclusive worker shutdown/lease ownership has been established.
 // Recovery never automatically replays a request whose native effect is unknown.
 async function recoverInterrupted(){return transaction(pool,async db=>(await db.query("UPDATE iam.tool_outbox SET status='uncertain',error_code='worker_interrupted',finished_at=now() WHERE status='dispatching' RETURNING id")).rows);}
 return {runOne,recoverInterrupted};
}
module.exports={queuedOperation,createWorker};
