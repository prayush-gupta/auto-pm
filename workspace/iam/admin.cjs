'use strict';
const crypto=require('node:crypto');
const {transaction,snapshot,authorized}=require('./transaction.cjs');
const {evaluate,authentication,ROLES,CAPABILITIES}=require('./policy.cjs');
const membership=require('./membership.cjs'),lifecycle=require('./lifecycle.cjs'),auditLog=require('./audit.cjs');
const {exportAudit}=require('./audit-export.cjs');
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function uuid(value){if(typeof value!=='string'||!UUID.test(value))throw Object.assign(Error('Enter a valid identifier.'),{code:'IAM_VALIDATION'});return value;}
function createAdmin({pool,refreshProvider,audit=auditLog.append,adapters={},executionAuthority,managedLifecycle=false,nativeAuthentication=false,verifyLifecycleTarget,checkpointStatus=()=>({status:"unconfigured"})}) {
 const localFreshness=async(db,session,context)=>{
  if(context.providerEvidence?.providerAvailable===true&&Date.now()-context.providerEvidence.verifiedAt<=1500)return {...session,providerAvailable:true,verifiedAt:context.providerEvidence.verifiedAt};
  // Control transactions may outlive the initial HTTP observation under RLS or
  // contention. Obtain new authoritative evidence; never extend its lifetime.
  if(typeof refreshProvider==='function'){const current=await refreshProvider(db,session,context);context.providerEvidence=current;return current;}
  return {...session,providerAvailable:false};
 };
 const options={refreshProvider:localFreshness};
 const load=(context)=>async(db,actor)=>{
  if(actor!==context.actorId)throw Error('Actor mismatch');
  const state=await snapshot(db,actor,context.sessionId);
  state.session=await localFreshness(db,state.session,context);
  return state;
 };
 const independent=async(db,id)=>{
  const row=(await db.query('SELECT * FROM iam.independent_authorizations WHERE id=$1 AND consumed_at IS NULL AND expires_at>now() FOR UPDATE',[uuid(id)])).rows[0];
  if(!row)return null;
  const issuer=(await db.query(`SELECT 1 FROM pm_workspace.users u JOIN iam.role_assignments a ON a.user_id=u.identity_id
   WHERE u.identity_id=$1 AND u.lifecycle='active' AND a.role='administrator' AND a.revoked_at IS NULL`,[row.actor_id])).rowCount;
  if(!issuer)return null;
  await db.query('UPDATE iam.independent_authorizations SET consumed_at=now() WHERE id=$1',[id]);
  return {verified:true,actorId:row.actor_id,targetId:row.target_id,operation:row.operation,expiresAt:require('../timeout-policy.cjs').timestamp(row.expires_at)};
 };
 return {
  async execution(context,body){
   if(typeof executionAuthority?.issuerKey!=='function'||typeof executionAuthority?.resolveResource!=='function')throw Error('Execution issuer unavailable');
   const key=await executionAuthority.issuerKey();
   return require('./executions.cjs').startHuman(pool,context,{projectId:uuid(body.projectId),policyId:uuid(body.policyId),actions:body.actions,resources:body.resources,requestKey:body.requestKey,audience:body.audience,resolveResource:executionAuthority.resolveResource,refreshProvider:localFreshness,...key,audit});
  },
  async projectPolicy(context,body){return require('./project-policy.cjs').configure(pool,context,{projectId:uuid(body.projectId),workspaceId:uuid(body.workspaceId),actions:body.actions,integrationActions:body.integrationActions,enabled:body.enabled,expectedVersion:body.expectedVersion,refreshProvider:localFreshness,audit});},
  async serviceCreate(context,body){return require('./services.cjs').create(pool,context,{name:body.name,type:body.type,refreshProvider:localFreshness,audit});},
  async serviceGrant(context,body){return require('./services.cjs').grant(pool,context,{serviceId:uuid(body.serviceId),workspaceId:uuid(body.workspaceId),projectId:uuid(body.projectId),actions:body.actions,resources:body.resources,credentialRef:body.credentialRef,expiresAt:body.expiresAt,refreshProvider:localFreshness,audit});},
  async serviceRevoke(context,body){return require('./services.cjs').revoke(pool,context,{grantId:uuid(body.grantId),refreshProvider:localFreshness,audit});},
  async prepare(context){
   const state=await transaction(pool,async db=>{const s=await snapshot(db,context.actorId,context.sessionId);if(refreshProvider)s.session=await refreshProvider(db,s.session,context);return s;});
   context.providerEvidence=state.session;return context;
  },
  async session(context){return transaction(pool,async db=>{const state=await load(context)(db,context.actorId);return authentication(state,false)?{allowed:false,managed:true,nativeAuthentication,loginUrl:nativeAuthentication?'/':'/api/iam/login'}:{allowed:true,managed:true,nativeAuthentication,loginUrl:'/api/iam/login',userId:state.identity.id,login:(await db.query('SELECT login FROM pm_workspace.users WHERE identity_id=$1',[context.actorId])).rows[0]?.login,admin:state.assignments.some(a=>a.role==='administrator'&&a.scope==='platform'),roles:state.assignments,capabilities:state.capabilities};});},
  hierarchy:require('../project-hierarchy.cjs').create({pool,load,audit}),
  async permissions(context,body){return transaction(pool,async db=>{
   const state=await load(context)(db,context.actorId);
   const project=body.projectId?(await db.query('SELECT id,workspace_id FROM pm_workspace.features WHERE id=$1',[uuid(body.projectId)])).rows[0]:null;
   const scope=project?{workspaceId:project.workspace_id,projectId:project.id}:undefined;
   const actions=Object.keys(require('./policy.cjs').RULES).filter(operation=>evaluate(state,{operation,scope,interfaceAction:true}).allowed);
   return {managed:true,actions};
  });},
  async userActivity(context,query){return require('./user-activity.cjs').read(pool,context,query,options);},
  async users(context){return authorized(pool,context,{operation:'users.invite'},async db=>(await db.query(`SELECT u.identity_id AS id,u.login,u.lifecycle,u.identity_type,u.protected_recovery,(SELECT coalesce(jsonb_agg(jsonb_build_object('assignmentId',a.id,'role',a.role,'scope',a.scope,'workspaceId',a.workspace_id,'projectId',a.project_id,'capabilities',(SELECT coalesce(jsonb_agg(c.capability),'[]'::jsonb) FROM iam.capability_grants c WHERE c.assignment_id=a.id AND c.revoked_at IS NULL))),'[]'::jsonb) FROM iam.role_assignments a WHERE a.user_id=u.identity_id AND a.revoked_at IS NULL) AS assignments FROM pm_workspace.users u ORDER BY u.login`)).rows,options);},
  async invite(context,body,correlationId){
   const login=String(body.login||'').trim().toLowerCase();if(!/^[a-z0-9._@-]{2,80}$/.test(login))throw Object.assign(Error('Use 2–80 letters, numbers, dots, underscores, @ or hyphens for the login.'),{code:'IAM_VALIDATION'});
   return authorized(pool,context,{operation:'users.invite'},async db=>{
    const id=crypto.randomUUID();
    const email=String(body.email||(/@/.test(login)?login:'')).trim().toLowerCase();
    if(managedLifecycle&&!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))throw Object.assign(Error('A valid email is required for connected accounts.'),{code:'IAM_VALIDATION'});
    const credentials=nativeAuthentication?await require('./native.cjs').password(body.password):{salt:crypto.randomBytes(16).toString('hex'),hash:crypto.randomBytes(64).toString('hex')};
    await db.query("INSERT INTO pm_workspace.users(login,role,salt,hash,enabled,identity_id,lifecycle) VALUES($1,'member',$2,$3,$5,$4,$6)",[login,credentials.salt,credentials.hash,id,nativeAuthentication,nativeAuthentication?'active':'invited']);
    if(nativeAuthentication){await require('./native.cjs').link(db,id);if(email)await require('./central-provisioning.cjs').enqueue(db,{userId:id,actorId:context.actorId,correlationId,email,name:body.name});}
    await audit(db,{actorId:context.actorId,operation:'users.invite',resource:id,decision:'allowed',correlationId,payload:{status:'invited'}});
    if(managedLifecycle){await require('./managed-lifecycle.cjs').enqueue(db,{userId:id,actorId:context.actorId,status:'invited',correlationId,email,name:body.name});await require('./central-provisioning.cjs').enqueue(db,{userId:id,actorId:context.actorId,correlationId,email,name:body.name});}
    return {id,status:nativeAuthentication?'active':'invited'};
   },options);
  },
  async password(context,body,correlationId){return authorized(pool,context,{operation:'users.lifecycle'},async db=>{
   if(!nativeAuthentication)throw Error('Native passwords are not enabled');
   const targetId=uuid(body.targetId),credentials=await require('./native.cjs').password(body.password);
   const target=(await db.query("UPDATE pm_workspace.users SET salt=$2,hash=$3 WHERE identity_id=$1 AND NOT protected_recovery AND identity_type='human' RETURNING identity_id",[targetId,credentials.salt,credentials.hash])).rows[0];
   if(!target)throw Error('Unknown user');
   await db.query('UPDATE iam.sessions SET revoked_at=now() WHERE user_id=$1 AND revoked_at IS NULL',[targetId]);
   await audit(db,{actorId:context.actorId,operation:'users.password.reset',resource:targetId,decision:'succeeded',correlationId});return {ok:true};
  },options);},
  async lifecycle(context,body,correlationId){return lifecycle.transition(pool,{actorId:context.actorId,targetId:uuid(body.targetId),status:body.status,loadSnapshot:load(context),audit,correlationId,nativeAuthentication,verifyTarget:verifyLifecycleTarget,onTransition:managedLifecycle||nativeAuthentication?async(db,result)=>{if(managedLifecycle)await require('./managed-lifecycle.cjs').enqueue(db,{userId:result.identity_id,actorId:context.actorId,status:result.lifecycle,correlationId});await require('./central-provisioning.cjs').enqueue(db,{userId:result.identity_id,actorId:context.actorId,correlationId});}:undefined});},
  async grant(context,body,correlationId){
   const scope={type:body.scope?.type,workspaceId:body.scope?.workspaceId?uuid(body.scope.workspaceId):null,projectId:body.scope?.projectId?uuid(body.scope.projectId):null};
   if(!['platform','workspace','project'].includes(scope.type))throw Error('Invalid assignment scope');
   return membership.grant(pool,{actorId:context.actorId,targetId:uuid(body.targetId),role:body.role,scope,capability:body.capability,
    independentAuthorizationId:body.independentAuthorizationId,loadIndependentAuthorization:independent,loadSnapshot:load(context),audit,correlationId});
  },
  async revoke(context,body,correlationId){return membership.revoke(pool,{actorId:context.actorId,assignmentId:uuid(body.assignmentId),capability:body.capability,loadSnapshot:load(context),audit,correlationId});},
  async preset(context,body,correlationId){
   const preset=require('./presets.cjs').PRESETS[body.preset];if(!preset)throw Error('Unknown responsibility preset');
   return transaction(pool,async db=>{
    const scope={type:body.scope?.type,workspaceId:body.scope?.workspaceId?uuid(body.scope.workspaceId):null,projectId:body.scope?.projectId?uuid(body.scope.projectId):null};
    const common={actorId:context.actorId,targetId:uuid(body.targetId),role:preset.role,scope,loadSnapshot:load(context),loadIndependentAuthorization:independent,audit,correlationId};
    const role=await membership.grantInTransaction(db,{...common,independentAuthorizationId:body.roleIndependentAuthorizationId});
    for(const capability of preset.capabilities)await membership.grantInTransaction(db,{...common,capability,independentAuthorizationId:body.capabilityAuthorizationIds?.[capability]});
    return {...role,preset:body.preset};
   });
  },
  async authorizeIndependently(context,body,correlationId){return authorized(pool,context,{operation:'roles.platform.assign'},async db=>{
   const targetId=uuid(body.targetId);if(targetId===context.actorId||!['roles.platform.assign','workflows.manage'].includes(body.operation))throw Error('Invalid independent authorization');
   const row=(await db.query("INSERT INTO iam.independent_authorizations(actor_id,target_id,operation,expires_at) VALUES($1,$2,$3,$4) RETURNING id",[context.actorId,targetId,body.operation,require('../timeout-policy.cjs').date('security.approval')])).rows[0];
   await audit(db,{actorId:context.actorId,operation:'administration.independent.authorize',resource:targetId,decision:'allowed',correlationId,payload:{status:'authorized'}});return row;
  },options);},
  async features(context){return transaction(pool,async db=>{
   const state=await load(context)(db,context.actorId);if(authentication(state,false))throw Error('Authentication required');
   const metadata=(await db.query(`SELECT f.id,f.id AS "featureId",f.parent_project_id AS "projectId",
    f.name,f.workspace_id,f.state,f.updated_at,c.name AS "projectName",pm_workspace.effective_tracker(f.binding_mode,f.tracker_override_id,c.tracker_project_id)::text AS "trackerProjectId",
    (f.content ? 'finalized') AS finalized,(f.content ? 'documentation') AS documentation,
    (COALESCE(f.content->'archived'='true'::jsonb,false) OR c.archived_at IS NOT NULL) AS archived
    FROM pm_workspace.features f LEFT JOIN pm_workspace.projects c ON c.id=f.parent_project_id AND c.workspace_id=f.workspace_id
    WHERE f.workspace_id IS NOT NULL ORDER BY f.updated_at DESC,f.id`)).rows;
   return metadata.filter(p=>evaluate(state,{operation:'memberships.manage',scope:{workspaceId:p.workspace_id,projectId:p.id}}).allowed||evaluate(state,{operation:'content.view',scope:{workspaceId:p.workspace_id,projectId:p.id}}).allowed);
  });},
  async access(context,body){return transaction(pool,async db=>{
   const state=await load(context)(db,context.actorId),scope={workspaceId:uuid(body.workspaceId),projectId:uuid(body.projectId)};
   if(!evaluate(state,{operation:'memberships.manage',scope}).allowed)throw Error('Access administration denied');
   return {roles:ROLES,capabilities:CAPABILITIES,assignments:(await db.query(`SELECT a.*,array_remove(array_agg(c.capability) FILTER(WHERE c.revoked_at IS NULL),NULL) AS capabilities
    FROM iam.role_assignments a LEFT JOIN iam.capability_grants c ON c.assignment_id=a.id
    WHERE a.workspace_id=$1 AND a.project_id=$2 AND a.revoked_at IS NULL GROUP BY a.id`,[scope.workspaceId,scope.projectId])).rows};
  });},
  async revokeSessions(context,body,correlationId){return authorized(pool,context,{operation:'users.lifecycle'},async db=>{
   const targetId=uuid(body.targetId),user=(await db.query('SELECT lifecycle,protected_recovery FROM pm_workspace.users WHERE identity_id=$1 FOR UPDATE',[targetId])).rows[0];
   if(!user||user.protected_recovery)throw Error('Protected or unknown identity');
   await db.query('UPDATE iam.sessions SET revoked_at=coalesce(revoked_at,now()) WHERE user_id=$1',[targetId]);
   await db.query('UPDATE iam.execution_authorizations SET revoked_at=coalesce(revoked_at,now()) WHERE user_id=$1',[targetId]);
   await db.query("INSERT INTO iam.revocations(user_id,reason) VALUES($1,'administrative_session_revocation')",[targetId]);
   if(managedLifecycle)await require('./managed-lifecycle.cjs').enqueue(db,{userId:targetId,actorId:context.actorId,status:user.lifecycle,correlationId,revokeSessions:true});
   await audit(db,{actorId:context.actorId,operation:'users.sessions.revoke',resource:targetId,decision:'allowed',correlationId,payload:{status:'revoked'}});
   return {status:'revoked',providerStatus:managedLifecycle?'queued':'unconfigured'};
  },{...options,exclusive:true});},
  async queueProvisioning(context,body,correlationId){return authorized(pool,context,{operation:'reconciliation.configure'},async db=>{
   if(!['openproject','outline'].includes(body.system)||typeof body.externalId!=='string')throw Error('Explicit native account required');
   const account=(await db.query('SELECT * FROM iam.managed_accounts WHERE system=$1 AND external_id=$2 FOR UPDATE',[body.system,body.externalId])).rows[0];
   if(!account?.managed||account.protected)throw Object.assign(Error('Managed account access denied'),{code:'IAM_DENIED'});
   const result=(await db.query('INSERT INTO iam.provisioning_jobs(system,external_id,desired) VALUES($1,$2,$3) RETURNING id,status',[body.system,body.externalId,JSON.stringify({actorId:context.actorId,sessionId:context.sessionId,correlationId})])).rows[0];
   await audit(db,{actorId:context.actorId,operation:'provisioning.request',resource:result.id,decision:'allowed',correlationId,payload:{system:body.system,status:'pending'}});return result;
  },options);},
  async provisioning(context){return authorized(pool,context,{operation:'integrations.manage'},async db=>(await db.query('SELECT j.id,j.system,j.external_id,j.status,j.attempts,j.next_attempt_at,j.error_code FROM iam.provisioning_jobs j ORDER BY j.next_attempt_at DESC LIMIT 200')).rows,options);},
  async retryProvisioning(context,body,correlationId){return authorized(pool,context,{operation:'integrations.manage'},async db=>{
   const job=(await db.query("SELECT j.id FROM iam.provisioning_jobs j JOIN iam.managed_accounts a USING(system,external_id) WHERE j.id=$1 AND j.status IN ('failed','retry','manual_verification_required','denied') AND a.managed AND NOT a.protected FOR UPDATE OF j,a",[uuid(body.jobId)])).rows[0];
   if(!job)throw Object.assign(Error('Managed retryable job access denied'),{code:'IAM_DENIED'});
   await db.query("UPDATE iam.provisioning_jobs SET status='pending',attempts=0,next_attempt_at=now(),error_code=NULL WHERE id=$1",[job.id]);
   await audit(db,{actorId:context.actorId,operation:'provisioning.retry',resource:job.id,decision:'allowed',correlationId,payload:{status:'pending'}});return {id:job.id,status:'pending'};
  },options);},
  async connected(context){return authorized(pool,context,{operation:'integrations.manage'},async db=>(await db.query('SELECT system,external_id,user_id,managed,protected,origin,desired,observed,last_verified_at,status FROM iam.managed_accounts ORDER BY system,external_id')).rows,options);},
  async reconcile(context,body,correlationId){return authorized(pool,context,{operation:'reconciliation.configure'},async db=>{
   if(!['observe','dry-run'].includes(body.mode))throw Error('Automatic or corrective reconciliation requires controlled operational authorization');
   const accounts=(await db.query('SELECT * FROM iam.managed_accounts ORDER BY system,external_id')).rows;
   const {reconcile}=require('./reconciliation.cjs'),results=[];
   for(const row of accounts){const account={system:row.system,externalId:row.external_id,managed:row.managed,protected:row.protected,desired:row.desired};
    const adapter=adapters[row.system];const result=adapter?await reconcile(account,{adapter,mode:body.mode}):{status:'manual_verification_required',changes:[]};results.push({system:row.system,externalId:row.external_id,...result});}
   await audit(db,{actorId:context.actorId,operation:'reconciliation.'+body.mode,decision:'allowed',correlationId,payload:{count:results.length}});return results;
  },options);},
  async audit(context,body,correlationId){return exportAudit(pool,{actorId:context.actorId,scope:body.scope,after:body.after||0,limit:body.limit||100,loadSnapshot:load(context),audit,correlationId});},
  async security(context){return authorized(pool,context,{operation:'integrations.manage'},async db=>({control:(await db.query('SELECT * FROM iam.control_state WHERE id=1')).rows[0],
   checkpoint:checkpointStatus(),revocations:(await db.query('SELECT count(*)::int AS count FROM iam.revocations')).rows[0].count,directAccessDefault:false}),options);}
 };
}
module.exports={createAdmin};
