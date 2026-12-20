'use strict';
const {transaction}=require('./transaction.cjs'),audit=require('./audit.cjs');
// Enqueue in the same transaction as local invitation/revocation. Provider
// failures can never roll back the already committed local access revocation.
async function enqueue(db,{userId,actorId,status,correlationId,revokeSessions=false,email,name}){
 await db.query(`INSERT INTO iam.managed_accounts(system,external_id,user_id,managed,protected,origin,desired,status)
 VALUES('authentik',$1::text,$1::uuid,true,false,'managed-invitation',$2,'pending')
 ON CONFLICT(system,external_id) DO NOTHING`,[userId,JSON.stringify({lifecycle:status,email,name})]);
 const account=(await db.query("SELECT managed,protected,user_id FROM iam.managed_accounts WHERE system='authentik' AND external_id=$1",[userId])).rows[0];
 if(!account?.managed||account.protected||account.user_id!==userId)throw Error('Managed provider ownership required');
 await db.query(`INSERT INTO iam.provisioning_jobs(system,external_id,desired) VALUES('authentik',$1,$2)`,[userId,JSON.stringify({lifecycle:status,actorId,correlationId,revokeSessions})]);
}
function createWorker({pool,provider,issuer}){
 if(!pool||!provider||!issuer)throw Error('Managed lifecycle dependencies required');
 async function runOne(){return transaction(pool,async db=>{
  // One job per identity under row locks. Network effects are idempotent and
  // local receipts commit only after native observation succeeds.
  const control=(await db.query('SELECT provisioning_frozen FROM iam.control_state WHERE id=1')).rows[0];
  if(!control||control.provisioning_frozen)return null;
  const job=(await db.query(`SELECT j.* FROM iam.provisioning_jobs j
   WHERE j.system='authentik' AND j.status IN ('pending','retry') AND j.next_attempt_at<=now()
   ORDER BY j.next_attempt_at,j.id FOR UPDATE SKIP LOCKED LIMIT 1`)).rows[0];
  if(!job)return null;
  const account=(await db.query("SELECT * FROM iam.managed_accounts WHERE system='authentik' AND external_id=$1 FOR NO KEY UPDATE",[job.external_id])).rows[0];
  let user=(await db.query('SELECT identity_id,login,lifecycle,protected_recovery FROM pm_workspace.users WHERE identity_id=$1',[account.user_id])).rows[0];
  if(!account.managed||account.protected||user.protected_recovery){await db.query("UPDATE iam.provisioning_jobs SET status='excluded' WHERE id=$1",[job.id]);return {id:job.id,status:'excluded'};}
  await db.query('SAVEPOINT provider_operation');
  try{
   let link=(await db.query('SELECT * FROM iam.provider_links WHERE user_id=$1 AND issuer=$2 FOR UPDATE',[user.identity_id,issuer])).rows[0];
   let observed;
   if(!link&&user.lifecycle==='invited'){
    observed=await provider.ensureAccount({userId:user.identity_id,name:account.desired.name||user.login,email:account.desired.email});
    await require('./lifecycle.cjs').linkProvider(db,{userId:user.identity_id,issuer,subject:observed.subject,verifiedIdentity:{issuer,subject:observed.subject,userId:user.identity_id}});
    link={subject:observed.subject};
   }
   if(!link)throw Error('Verified provider mapping required');
   // Do not hold a local identity lock while waiting on the provider: local
   // suspension must commit independently. Re-read after account creation.
   user=(await db.query('SELECT identity_id,login,lifecycle,protected_recovery FROM pm_workspace.users WHERE identity_id=$1',[account.user_id])).rows[0];
   // Always use current local state, never the queued historical desired state.
   if(['suspended','deactivated','anonymised'].includes(user.lifecycle))await provider.suspend(link.subject);
   if(job.desired.revokeSessions)await provider.revokeSessions(link.subject);
   observed=await provider.observe(link.subject);if(!observed)throw Error('Provider observation required');
   if(['suspended','deactivated','anonymised'].includes(user.lifecycle)&&observed.enabled)throw Error('Provider suspension not verified');
   await db.query('UPDATE iam.provider_links SET enabled=$3,verified_at=now() WHERE user_id=$1 AND issuer=$2',[user.identity_id,issuer,observed.enabled]);
   await db.query("UPDATE iam.managed_accounts SET observed=$2,last_verified_at=now(),status=$3,desired=desired||$4::jsonb WHERE system='authentik' AND external_id=$1",[job.external_id,JSON.stringify(observed),observed.enabled?'verified':'provider_disabled',JSON.stringify({lifecycle:user.lifecycle})]);
   await db.query("UPDATE iam.provisioning_jobs SET status='succeeded',attempts=attempts+1,error_code=NULL WHERE id=$1",[job.id]);
   await audit.append(db,{actorId:job.desired.actorId,operation:'provisioning.lifecycle',resource:user.identity_id,decision:'allowed',correlationId:job.desired.correlationId,payload:{status:'succeeded',lifecycle:user.lifecycle}});
   return {id:job.id,status:'succeeded'};
  }catch{
   await db.query('ROLLBACK TO SAVEPOINT provider_operation');
   const failed=(await db.query("UPDATE iam.provisioning_jobs SET status=CASE WHEN attempts>=9 THEN 'failed' ELSE 'retry' END,attempts=attempts+1,next_attempt_at=now()+make_interval(secs=>least(3600,5*power(2,least(attempts,9)))::integer),error_code='PROVIDER_UNAVAILABLE' WHERE id=$1 RETURNING status",[job.id])).rows[0];
   await audit.append(db,{actorId:job.desired.actorId,operation:'provisioning.lifecycle',resource:user.identity_id,decision:'retry',correlationId:job.desired.correlationId,payload:{status:'provider_unavailable'}});
   return {id:job.id,status:failed.status};
  }
 });}
 return {runOne};
}
module.exports={enqueue,createWorker};
