'use strict';
const {transaction,snapshot}=require('./transaction.cjs'),{evaluate}=require('./policy.cjs'),audit=require('./audit.cjs');
// Only explicitly authorized jobs are executed. No automatic reconciliation.
function createWorker({pool,adapters={},refreshProvider}){
 if(!pool||typeof refreshProvider!=='function')throw Error('Provisioning authority required');
 async function runOne(){return transaction(pool,async db=>{
  const control=(await db.query('SELECT provisioning_frozen FROM iam.control_state WHERE id=1')).rows[0];if(!control||control.provisioning_frozen)return null;
  const job=(await db.query("SELECT * FROM iam.provisioning_jobs WHERE system IN ('openproject','outline') AND status IN ('pending','retry') AND next_attempt_at<=now() ORDER BY next_attempt_at,id FOR UPDATE SKIP LOCKED LIMIT 1")).rows[0];if(!job)return null;
  await db.query("SELECT pg_advisory_xact_lock_shared(hashtextextended('iam:administration',0))");
  const account=(await db.query('SELECT * FROM iam.managed_accounts WHERE system=$1 AND external_id=$2 FOR NO KEY UPDATE',[job.system,job.external_id])).rows[0];
  if(account.origin==='central-user'){
   await db.query('SAVEPOINT central_native_operation');
   try{return await require('./central-provisioning.cjs').run(db,job,account,adapters[job.system]);}
   catch{await db.query('ROLLBACK TO SAVEPOINT central_native_operation');
    const status=job.attempts>=9?'failed':'retry';
    await db.query("UPDATE iam.provisioning_jobs SET status=$2,attempts=attempts+1,error_code='NATIVE_SYNC_FAILED',next_attempt_at=now()+make_interval(secs=>least(3600,5*power(2,least(attempts,9)))::integer) WHERE id=$1",[job.id,status]);
    await db.query('UPDATE iam.managed_accounts SET status=$3 WHERE system=$1 AND external_id=$2',[job.system,job.external_id,status]);
    await audit.append(db,{actorId:job.desired.actorId,operation:'provisioning.native',resource:account.user_id,decision:status,correlationId:job.desired.correlationId,payload:{system:job.system,status:'automated'}});
    return {id:job.id,status};
   }
  }
  const subject=(await db.query('SELECT protected_recovery,lifecycle FROM pm_workspace.users WHERE identity_id=$1',[account.user_id])).rows[0];
  const update=async(status,errorCode=null)=>{await audit.append(db,{actorId:job.desired.actorId,operation:'provisioning.result',resource:job.external_id,decision:status,correlationId:job.desired.correlationId||require('node:crypto').randomUUID(),payload:{system:job.system,status}});await db.query("UPDATE iam.provisioning_jobs SET status=$2,attempts=attempts+1,error_code=$3,next_attempt_at=now()+make_interval(secs=>least(3600,5*power(2,least(attempts,9)))::integer) WHERE id=$1",[job.id,status,errorCode]);return {id:job.id,status};};
  if(!account.managed||account.protected||!subject||subject.protected_recovery)return update('excluded');
  const authorize=async()=>{
   if(!job.desired.actorId||!job.desired.sessionId)return false;
   const state=await snapshot(db,job.desired.actorId,job.desired.sessionId);
   state.session=await refreshProvider(db,state.session,{actorId:job.desired.actorId,sessionId:job.desired.sessionId});
   return evaluate(state,{operation:'reconciliation.configure'}).allowed;
  };
  try{if(!await authorize())return update('denied','AUTHORITY_UNAVAILABLE');}catch{return update(job.attempts>=9?'failed':'retry','AUTHORITY_UNAVAILABLE');}
  const adapter=adapters[job.system];
  if(!adapter)return update('manual_verification_required','ADAPTER_UNAVAILABLE');
  const result=await require('./reconciliation.cjs').reconcile({system:job.system,externalId:job.external_id,managed:true,protected:false,desired:subject.lifecycle==='active'?account.desired:{enabled:false}},{adapter,mode:'correct',authorizeCorrection:authorize,audit:event=>audit.append(db,{actorId:job.desired.actorId,operation:event.operation,resource:job.external_id,decision:event.status||'attempt',correlationId:job.desired.correlationId,payload:{system:job.system,status:event.status||'attempt'}})});
  await db.query('UPDATE iam.managed_accounts SET status=$3,last_verified_at=CASE WHEN $3=\'verified\' THEN now() ELSE last_verified_at END WHERE system=$1 AND external_id=$2',[job.system,job.external_id,result.status]);
  let status=result.status==='verified'?'succeeded':result.status==='retryable_failure'?(job.attempts>=9?'failed':'retry'):['excluded','independently_disabled'].includes(result.status)?result.status:'manual_verification_required';
  return update(status,result.errorCode||null);
 });}
 return {runOne};
}
module.exports={createWorker};
