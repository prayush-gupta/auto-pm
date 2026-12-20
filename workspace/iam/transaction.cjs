'use strict';
const {evaluate}=require('./policy.cjs');
const {AsyncLocalStorage}=require('node:async_hooks');
const observations=new AsyncLocalStorage();
function retainRevocation(observation){const pending=observations.getStore();if(pending)pending.push(observation);}
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// Only the session resolver supplies actorId. HTTP fields must never supply it.
async function transaction(pool,run) {
 const db=await pool.connect();let broken=false;const pending=[];
 try {await db.query('BEGIN');const result=await observations.run(pending,()=>run(db));await db.query('COMMIT');return result;}
 catch(error) {
  try {await db.query('ROLLBACK');}catch{broken=true;}
  // A denied administrative transaction must not undo a verified provider-side
  // revocation and accidentally restore outage-grace eligibility.
  if(!broken&&pending.length)try{
   await db.query('BEGIN');
   for(const observation of pending){
    await db.query('UPDATE iam.sessions SET revoked_at=coalesce(revoked_at,now()) WHERE id=$1',[observation.sessionId]);
    if(observation.disabled)await db.query('UPDATE iam.provider_links SET enabled=false,verified_at=now() WHERE issuer=$1 AND subject=$2',[observation.issuer,observation.subject]);
   }
   await db.query('COMMIT');
  }catch{broken=true;}
  throw error;
 }
 finally {db.release(broken);}
}
async function snapshot(db,actorId,sessionId) {
 const user=(await db.query(`SELECT identity_id AS id,lifecycle AS status,protected_recovery AS protected,
 authorization_version AS version,identity_type AS type FROM pm_workspace.users WHERE identity_id=$1`,[actorId])).rows[0];
 if(!user)throw Error('IAM identity unavailable');
 const s=(await db.query(`SELECT s.*,p.enabled AS provider_enabled FROM iam.sessions s
 JOIN iam.provider_links p ON p.issuer=s.issuer AND p.subject=s.subject AND p.user_id=s.user_id
 WHERE s.id=$1 AND s.user_id=$2 AND s.revoked_at IS NULL`,[sessionId,actorId])).rows[0];
 const assignments=(await db.query(`SELECT id,user_id AS "userId",role,scope,workspace_id AS "workspaceId",
 project_id AS "projectId" FROM iam.role_assignments WHERE user_id=$1 AND revoked_at IS NULL`,[actorId])).rows;
 const capabilities=(await db.query(`SELECT c.assignment_id AS "assignmentId",c.capability FROM iam.capability_grants c
 JOIN iam.role_assignments a ON a.id=c.assignment_id WHERE a.user_id=$1 AND a.revoked_at IS NULL AND c.revoked_at IS NULL`,[actorId])).rows;
 const control=(await db.query('SELECT maintenance FROM iam.control_state WHERE id=1')).rows[0];
 return {maintenance:control?.maintenance!==false,identity:user,assignments,capabilities,session:s?{userId:actorId,valid:true,providerEnabled:s.provider_enabled,
  // Provider live revalidation must set this explicitly after a supported provider check.
  providerAvailable:false,expiresAt:require('../timeout-policy.cjs').timestamp(s.expires_at),verifiedAt:+new Date(s.verified_at),mfa:s.mfa,authenticatedAt:+new Date(s.authenticated_at),authenticationMethod:s.authentication_method}:null};
}
async function authorized(pool,context,request,run,{refreshProvider,exclusive=false,trustedState}={}) {
 if(!UUID.test(context.actorId)||!UUID.test(context.sessionId))throw Error('Invalid trusted session context');
 const outcome=await transaction(pool,async db=>{
  await db.query("SELECT set_config('iam.actor_id',$1,true),set_config('iam.session_id',$2,true)",[context.actorId,context.sessionId]);
  await db.query(exclusive?"SELECT pg_advisory_xact_lock(hashtextextended('iam:administration',0))":"SELECT pg_advisory_xact_lock_shared(hashtextextended('iam:administration',0))");
  const state=trustedState||await snapshot(db,context.actorId,context.sessionId);
  if(refreshProvider) state.session=await refreshProvider(db,state.session,context);
  const decision=evaluate(state,request);
  // Commit authoritative invalid-session observations even when the operation is
  // denied. Rolling them back could incorrectly revive outage-grace eligibility.
  if(!decision.allowed)return {denied:decision.reason};
  await db.query(`SELECT set_config('iam.actor_id',$1,true),set_config('iam.workspace_id',$2,true),
   set_config('iam.project_id',$3,true),set_config('iam.execution_id',$4,true),set_config('iam.session_id',$5,true),
   set_config('iam.operation',$6,true),set_config('iam.resource_id',$7,true),set_config('iam.resource_version',$8,true),set_config('iam.resource_kind',$9,true)`,
   [context.actorId,request.scope?.workspaceId||'',request.scope?.projectId||'',context.executionId||'',context.sessionId,
    request.operation,request.resource?.id||'',String(request.version??request.resource?.version??''),request.resource?.kind||'']);
  await db.query("SELECT set_config('iam.interface_action',$1,true)",[request.interfaceAction===true?'true':'false']);
  return {value:await run(db,state,decision)};
 });
 if(outcome.denied)throw Object.assign(Error('Access denied'),{code:'IAM_DENIED',reason:outcome.denied});
 return outcome.value;
}
module.exports={transaction,snapshot,authorized,retainRevocation};
