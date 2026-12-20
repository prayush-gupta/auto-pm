'use strict';
const {transaction}=require('./transaction.cjs');
const {evaluate}=require('./policy.cjs');
const STATES=Object.freeze({invited:['active','deactivated'],active:['suspended','deactivated'],suspended:['active','deactivated'],deactivated:['active','anonymised'],anonymised:[]});
async function transition(pool,{actorId,targetId,status,loadSnapshot,audit,correlationId,onTransition,verifyTarget,nativeAuthentication=false}) {
 if(!STATES[status] || typeof loadSnapshot!=='function' || typeof audit!=='function')throw Error('Invalid lifecycle request');
 return transaction(pool,async db=>{
  // Serializes all routine-admin/assignment/lifecycle changes using this protocol.
  await db.query("SELECT pg_advisory_xact_lock(hashtextextended('iam:administration',0))");
  const state=await loadSnapshot(db,actorId);
  if(state.identity.id!==actorId || !evaluate(state,{operation:'users.lifecycle'}).allowed)throw Error('Lifecycle permission denied');
  const target=(await db.query('SELECT identity_id,login,lifecycle,protected_recovery FROM pm_workspace.users WHERE identity_id=$1 FOR UPDATE',[targetId])).rows[0];
  if(!target || target.protected_recovery)throw Error('Protected or unknown identity');
  if(!STATES[target.lifecycle]?.includes(status))throw Error('Invalid lifecycle transition');
  if(status==='active'&&!nativeAuthentication) {
   if(verifyTarget)await verifyTarget(db,target);
   const link=(await db.query('SELECT 1 FROM iam.provider_links WHERE user_id=$1 AND enabled AND verified_at>now()-interval \'2 seconds\'',[targetId])).rows[0];
   if(!link)throw Error('Verified enabled provider account required');
  }
  if(status!=='active') {
   const admin=(await db.query("SELECT 1 FROM iam.role_assignments WHERE user_id=$1 AND role='administrator' AND revoked_at IS NULL",[targetId])).rowCount;
   const nativeAlternative=nativeAuthentication&&(await db.query("SELECT 1 FROM pm_workspace.users u JOIN iam.role_assignments a ON a.user_id=u.identity_id WHERE u.identity_id<>$1 AND u.enabled AND u.lifecycle='active' AND NOT u.protected_recovery AND a.role='administrator' AND a.scope='platform' AND a.revoked_at IS NULL LIMIT 1",[targetId])).rowCount;
   if(admin && !nativeAlternative && (nativeAuthentication || !(await db.query(`SELECT 1 FROM pm_workspace.users u JOIN iam.role_assignments a ON a.user_id=u.identity_id
    JOIN iam.provider_links p ON p.user_id=u.identity_id WHERE u.identity_id<>$1 AND u.lifecycle='active'
    AND NOT u.protected_recovery AND a.role='administrator' AND a.revoked_at IS NULL AND p.enabled AND p.mfa_enrolled
    AND p.normal_login_verified_at>now()-interval '5 minutes' AND p.verified_at>now()-interval '2 seconds' LIMIT 1`,[targetId])).rowCount))throw Error('Last functioning administrator');
  }
  const updated=(await db.query(`UPDATE pm_workspace.users SET lifecycle=$2,enabled=($2='active'),
   authorization_version=authorization_version+1 WHERE identity_id=$1 RETURNING identity_id,lifecycle,authorization_version`,[targetId,status])).rows[0];
  await db.query('DELETE FROM pm_workspace.sessions WHERE login=$1',[target.login]);
  await db.query('UPDATE iam.sessions SET revoked_at=now() WHERE user_id=$1 AND revoked_at IS NULL',[targetId]);
  await db.query('INSERT INTO iam.revocations(user_id,reason) VALUES($1,$2)',[targetId,'lifecycle:'+status]);
  await db.query("SELECT pg_notify('iam_revocations',$1)",[JSON.stringify({userId:targetId,version:updated.authorization_version})]);
  await audit(db,{actorId,operation:'users.lifecycle',resource:targetId,decision:'allowed',correlationId,payload:{from:target.lifecycle,to:status}});
  if(onTransition)await onTransition(db,updated);
  return updated;
 });
}
async function linkProvider(db,{userId,issuer,subject,verifiedIdentity}) {
 if(!verifiedIdentity || verifiedIdentity.issuer!==issuer || verifiedIdentity.subject!==subject || verifiedIdentity.userId!==userId)throw Error('Explicit verified immutable identity link required');
 if(!issuer || !subject)throw Error('Missing provider identity');
 // No email matching or collision adoption. Existing ownership cannot be reassigned.
 await db.query('INSERT INTO iam.provider_links(user_id,issuer,subject) VALUES($1,$2,$3)',[userId,issuer,subject]);
}
module.exports={STATES,transition,linkProvider};
