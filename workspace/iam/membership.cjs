'use strict';
const {transaction}=require('./transaction.cjs');
const {delegate}=require('./policy.cjs');
async function grantInTransaction(db,{actorId,targetId,role,scope,capability,independentAuthorizationId,loadSnapshot,loadIndependentAuthorization,audit,correlationId}) {
 if(typeof loadSnapshot!=='function'||typeof audit!=='function')throw Error('Missing authoritative administration dependencies');

  await db.query("SELECT pg_advisory_xact_lock(hashtextextended('iam:administration',0))");
  const state=await loadSnapshot(db,actorId);
  if(state.identity.id!==actorId)throw Error('Actor mismatch');
  const target=(await db.query('SELECT identity_id,protected_recovery,lifecycle FROM pm_workspace.users WHERE identity_id=$1 FOR UPDATE',[targetId])).rows[0];
  if(!target||!['invited','active'].includes(target.lifecycle))throw Error('Target identity unavailable');
  const independentAuthorization=independentAuthorizationId&&loadIndependentAuthorization?
   await loadIndependentAuthorization(db,independentAuthorizationId):null;
  const decision=delegate(state,{targetId,targetProtected:target.protected_recovery,role,scope,capability,independentAuthorization});
  if(!decision.allowed)throw Object.assign(Error('Delegation denied'),{reason:decision.reason});
  if(scope?.projectId) {
   const project=(await db.query('SELECT iam.lock_project_scope($1) AS workspace_id',[scope.projectId])).rows[0];
   if(!project||project.workspace_id!==scope.workspaceId)throw Error('Project workspace mismatch');
  }
  let assignment=(await db.query(`SELECT id FROM iam.role_assignments WHERE user_id=$1 AND role=$2 AND scope=$3
   AND workspace_id IS NOT DISTINCT FROM $4 AND project_id IS NOT DISTINCT FROM $5 AND revoked_at IS NULL`,
   [targetId,role,scope.type,scope.workspaceId||null,scope.projectId||null])).rows[0];
  if(capability&&!assignment)throw Error('Capability requires an existing eligible role assignment');
  if(!assignment)assignment=(await db.query(`INSERT INTO iam.role_assignments(user_id,role,scope,workspace_id,project_id,granted_by)
   VALUES($1,$2,$3,$4,$5,$6) RETURNING id`,[targetId,role,scope.type,scope.workspaceId||null,scope.projectId||null,actorId])).rows[0];
  if(capability)await db.query(`INSERT INTO iam.capability_grants(assignment_id,capability,granted_by) VALUES($1,$2,$3)
   ON CONFLICT(assignment_id,capability) DO UPDATE SET revoked_at=NULL,granted_by=excluded.granted_by`,[assignment.id,capability,actorId]);
  const version=(await db.query('UPDATE pm_workspace.users SET authorization_version=authorization_version+1 WHERE identity_id=$1 RETURNING authorization_version',[targetId])).rows[0].authorization_version;
  await db.query("SELECT pg_notify('iam_revocations',$1)",[JSON.stringify({userId:targetId,version})]);
  await audit(db,{actorId,workspaceId:scope.workspaceId,projectId:scope.projectId,operation:capability?'capabilities.grant':'memberships.grant',resource:targetId,decision:'allowed',correlationId,payload:{assignmentId:assignment.id,capability,version:Number(version)}});
  await require('./central-provisioning.cjs').enqueue(db,{userId:targetId,actorId,correlationId});
  return {assignmentId:assignment.id,version};
}
async function grant(pool,request){return transaction(pool,db=>grantInTransaction(db,request));}
async function revoke(pool,{actorId,assignmentId,capability,loadSnapshot,audit,correlationId}) {
 return transaction(pool,async db=>{
  await db.query("SELECT pg_advisory_xact_lock(hashtextextended('iam:administration',0))");
  const a=(await db.query('SELECT * FROM iam.role_assignments WHERE id=$1 AND revoked_at IS NULL FOR UPDATE',[assignmentId])).rows[0];
  if(!a)throw Error('Assignment unavailable');
  const target=(await db.query('SELECT identity_id,protected_recovery FROM pm_workspace.users WHERE identity_id=$1 FOR UPDATE',[a.user_id])).rows[0];
  const state=await loadSnapshot(db,actorId),scope={type:a.scope,workspaceId:a.workspace_id,projectId:a.project_id};
  // Removal never increases authority; independent escalation consent is not reused.
  const decision=delegate(state,{targetId:a.user_id,targetProtected:target.protected_recovery,role:a.role,scope,capability},Date.now(),{revocation:true});
  if(!decision.allowed)throw Object.assign(Error('Revocation denied'),{code:'IAM_DENIED',reason:decision.reason});
  if(a.role==='administrator'&&!capability){
   const replacement=state.session?.authenticationMethod==='local'?(await db.query("SELECT 1 FROM iam.role_assignments a JOIN pm_workspace.users u ON u.identity_id=a.user_id WHERE a.role='administrator' AND a.scope='platform' AND a.revoked_at IS NULL AND a.id<>$1 AND u.lifecycle='active' AND u.enabled AND NOT u.protected_recovery LIMIT 1",[a.id])).rowCount:(await db.query(`SELECT 1 FROM iam.role_assignments a JOIN pm_workspace.users u ON u.identity_id=a.user_id
    JOIN iam.provider_links p ON p.user_id=u.identity_id WHERE a.role='administrator' AND a.revoked_at IS NULL
    AND a.id<>$1 AND u.lifecycle='active' AND NOT u.protected_recovery AND p.enabled AND p.mfa_enrolled
    AND p.normal_login_verified_at>now()-interval '5 minutes' AND p.verified_at>now()-interval '2 seconds' LIMIT 1`,[a.id])).rowCount;
   if(!replacement)throw Error('Last functioning administrator');
  }
  if(capability)await db.query('UPDATE iam.capability_grants SET revoked_at=now() WHERE assignment_id=$1 AND capability=$2',[a.id,capability]);
  else {await db.query('UPDATE iam.role_assignments SET revoked_at=now() WHERE id=$1',[a.id]);await db.query('UPDATE iam.capability_grants SET revoked_at=now() WHERE assignment_id=$1',[a.id]);}
  const version=(await db.query('UPDATE pm_workspace.users SET authorization_version=authorization_version+1 WHERE identity_id=$1 RETURNING authorization_version',[a.user_id])).rows[0].authorization_version;
  await db.query('INSERT INTO iam.revocations(user_id,reason) VALUES($1,$2)',[a.user_id,capability?'capability_removed':'membership_removed']);
  await db.query("SELECT pg_notify('iam_revocations',$1)",[JSON.stringify({userId:a.user_id,version})]);
  await audit(db,{actorId,workspaceId:a.workspace_id,projectId:a.project_id,operation:capability?'capabilities.revoke':'memberships.revoke',resource:a.user_id,decision:'allowed',correlationId,payload:{assignmentId:a.id,capability,version:Number(version)}});
  await require('./central-provisioning.cjs').enqueue(db,{userId:a.user_id,actorId,correlationId});
  return {revoked:true,version};
 });
}
module.exports={grant,grantInTransaction,revoke};
