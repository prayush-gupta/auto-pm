'use strict';
const crypto=require('node:crypto');
const {authorized,transaction,snapshot}=require('./transaction.cjs');
const {evaluate}=require('./policy.cjs');
const {append,hash}=require('./audit.cjs');
const {issue}=require('./tokens.cjs');
const SERVICE_ACTIONS=new Set(['content.view','documents.generate','documents.edit','requirements.generate',
 'requirements.edit','execution.functional.start','development.execute','qa.execute','execution.summary','execution.output','execution.control']);
function restrictions(actions,resources){
 if(!Array.isArray(actions)||!actions.length||actions.some(a=>!SERVICE_ACTIONS.has(a))||new Set(actions).size!==actions.length||
 !Array.isArray(resources)||!resources.length||resources.some(r=>typeof r!=='string'||!r||r.length>200)||new Set(resources).size!==resources.length)throw Error('Explicit service restrictions required');
}
async function create(pool,context,{name,type='service',refreshProvider,audit=append}){
 if(!['service','agent'].includes(type)||typeof name!=='string'||!/^[a-z0-9._-]{2,80}$/.test(name))throw Error('Explicit service identity required');
 return authorized(pool,context,{operation:'integrations.manage'},async db=>{
  const id=crypto.randomUUID();
  // Native passwords remain unusable; a separate credential reference and
  // ordinary project role plus explicit grant are required before any action.
  await db.query(`INSERT INTO pm_workspace.users(login,role,salt,hash,enabled,identity_id,lifecycle,identity_type)
   VALUES($1,'member',$2,$3,false,$4,'active',$5)`,['service-'+name+'-'+id,crypto.randomBytes(16).toString('hex'),crypto.randomBytes(64).toString('hex'),id,type]);
  await audit(db,{actorId:context.actorId,serviceId:id,operation:'service.create',resource:id,decision:'allowed',correlationId:crypto.randomUUID(),payload:{status:'active'}});
  return {id,type};
 },{refreshProvider});
}
async function grant(pool,context,{serviceId,workspaceId,projectId,actions,resources,credentialRef,expiresAt,refreshProvider,audit=append}){
 restrictions(actions,resources);
 if(typeof credentialRef!=='string'||!credentialRef||credentialRef.length>200)throw Error('Service credential reference required');
 const maximumExpiry=+require('../timeout-policy.cjs').date('security.serviceGrant');
 if(expiresAt!==undefined&&(!Number.isFinite(expiresAt)||expiresAt<=Date.now()))throw Error('A future service grant expiry is required');
 expiresAt=new Date(Math.min(expiresAt??maximumExpiry,maximumExpiry));
 return authorized(pool,context,{operation:'integrations.manage'},async db=>{
  const user=(await db.query('SELECT identity_type,lifecycle,protected_recovery FROM pm_workspace.users WHERE identity_id=$1 FOR UPDATE',[serviceId])).rows[0];
  if(!user||!['service','agent'].includes(user.identity_type)||user.lifecycle!=='active'||user.protected_recovery)throw Error('Active service identity required');
  const project=(await db.query('SELECT workspace_id FROM pm_workspace.features WHERE id=$1',[projectId])).rows[0];
  if(project?.workspace_id!==workspaceId)throw Error('Foreign service scope');
  const row=(await db.query(`INSERT INTO iam.service_grants(service_id,workspace_id,project_id,actions,resources,credential_ref,expires_at,authorized_by)
   VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id,version`,[serviceId,workspaceId,projectId,JSON.stringify(actions),JSON.stringify(resources),credentialRef,expiresAt,context.actorId])).rows[0];
  await audit(db,{actorId:context.actorId,serviceId,workspaceId,projectId,operation:'service.grant',resource:row.id,decision:'allowed',correlationId:crypto.randomUUID(),payload:{status:'authorized',version:Number(row.version)}});
  return row;
 },{refreshProvider});
}
async function revoke(pool,context,{grantId,refreshProvider,audit=append}){
 return authorized(pool,context,{operation:'integrations.manage'},async db=>{
  await db.query('SELECT id FROM iam.execution_authorizations WHERE service_grant_id=$1 ORDER BY id FOR UPDATE',[grantId]);
  const row=(await db.query('UPDATE iam.service_grants SET revoked_at=now(),version=version+1 WHERE id=$1 RETURNING *',[grantId])).rows[0];
  if(!row)throw Error('Unknown service grant');
  await db.query('UPDATE iam.execution_authorizations SET revoked_at=now() WHERE service_grant_id=$1',[grantId]);
  await db.query("SELECT pg_notify('iam_revocations',$1)",[JSON.stringify({userId:row.service_id})]);
  await audit(db,{actorId:context.actorId,serviceId:row.service_id,workspaceId:row.workspace_id,projectId:row.project_id,operation:'service.revoke',resource:grantId,decision:'allowed',correlationId:crypto.randomUUID(),payload:{status:'revoked'}});
  return {revoked:true};
 },{refreshProvider});
}
// verifyCredential must independently authenticate the scheduler's credential
// reference, never accept a claimed serviceId or a shared administrator bearer.
async function start(pool,{grantId,credential,verifyCredential,resolveResource,policyId,actions,resources,privateKey,kid,audience,runKey,audit=append}){
 restrictions(actions,resources);
 if(runKey!==undefined&&(typeof runKey!=='string'||!/^[-A-Za-z0-9_:]{16,190}$/.test(runKey)))throw Error('Invalid scheduled run key');
 if(typeof verifyCredential!=='function'||typeof resolveResource!=='function')throw Error('Service authentication unavailable');
 return transaction(pool,async db=>{
  await db.query("SELECT pg_advisory_xact_lock_shared(hashtextextended('iam:administration',0))");
  const g=(await db.query('SELECT * FROM iam.service_grants WHERE id=$1 FOR UPDATE',[grantId])).rows[0];
  if(!g||g.revoked_at||require('../timeout-policy.cjs').timestamp(g.expires_at)<=Date.now()||await verifyCredential(g.credential_ref,credential,g.service_id)!==true)throw Error('Service credential denied');
  if(actions.some(a=>!g.actions.includes(a))||resources.some(r=>!g.resources.includes(r)))throw Error('Service grant exceeded');
  const projectPolicy=(await db.query('SELECT * FROM iam.project_execution_policies WHERE project_id=$1 AND workspace_id=$2 FOR SHARE',[g.project_id,g.workspace_id])).rows[0];
  if(!projectPolicy?.enabled||actions.some(a=>!projectPolicy.actions.includes(a)||!projectPolicy.integration_actions.includes(a)))throw Error('Current project or integration policy denied');
  const policy=(await db.query('SELECT * FROM iam.agent_policies WHERE id=$1 FOR SHARE',[policyId])).rows[0];
  if(!policy?.enabled||policy.service_id!==g.service_id||policy.workspace_id!==g.workspace_id||policy.project_id!==g.project_id||actions.some(a=>!policy.actions.includes(a)))throw Error('Agent policy denied');
  const state=await snapshot(db,g.service_id,null);
  state.serviceAuthority={valid:true,serviceId:g.service_id,workspaceId:g.workspace_id,projectId:g.project_id,expiresAt:require('../timeout-policy.cjs').timestamp(g.expires_at)};
  state.serviceActions=g.actions;
  for(const action of actions)for(const id of resources){
   const resource=await resolveResource(db,{projectId:g.project_id,resourceId:id,operation:action});
   if(resource?.id!==id||!evaluate(state,{operation:action,scope:{workspaceId:g.workspace_id,projectId:g.project_id},resource}).allowed)throw Error('Service role or resource denied');
  }
  const requestHash=hash({policyId,actions,resources});
  const prior=runKey?(await db.query('SELECT * FROM iam.service_runs WHERE grant_id=$1 AND run_key=$2',[grantId,runKey])).rows[0]:null;
  if(prior&&prior.request_hash!==requestHash)throw Error('Conflicting scheduled replay');
  let row=prior?(await db.query('SELECT * FROM iam.execution_authorizations WHERE id=$1',[prior.execution_id])).rows[0]:null;
  if(prior&&(!row||row.revoked_at||require('../timeout-policy.cjs').timestamp(row.expires_at)<=Date.now()||Number(row.authorization_version)!==Number(state.identity.version)||String(row.policy_version)!==String(policy.version)||String(row.service_grant_version)!==String(g.version)||String(row.project_policy_version)!==String(projectPolicy.version)))throw Error('Scheduled execution no longer valid');
  if(!prior)row=(await db.query(`INSERT INTO iam.execution_authorizations(user_id,service_id,workspace_id,project_id,authorization_version,actions,resources,agent_actions,project_actions,integration_actions,expires_at,policy_id,policy_version,service_grant_id,service_grant_version,project_policy_version)
   VALUES($1,$1,$2,$3,$4,$5,$6,$5,$5,$5,$7::timestamptz,$8,$9,$10,$11,$12) RETURNING id`,
   [g.service_id,g.workspace_id,g.project_id,state.identity.version,JSON.stringify(actions),JSON.stringify(resources),new Date(Math.min(require('../timeout-policy.cjs').timestamp(g.expires_at),+require('../timeout-policy.cjs').date('security.execution'))),policy.id,policy.version,g.id,g.version,projectPolicy.version])).rows[0];
  if(runKey&&!prior)await db.query('INSERT INTO iam.service_runs(grant_id,run_key,request_hash,execution_id) VALUES($1,$2,$3,$4)',[grantId,runKey,requestHash,row.id]);
  const execution={executionId:row.id,userId:g.service_id,serviceId:g.service_id,workspaceId:g.workspace_id,projectId:g.project_id,authorizationVersion:Number(state.identity.version),actions,resources};
  const lifetime=Math.min(300,Math.floor((Math.min(require('../timeout-policy.cjs').timestamp(g.expires_at),row.expires_at?require('../timeout-policy.cjs').timestamp(row.expires_at):Infinity)-Date.now())/1000));
  const token=issue({privateKey,kid,audience,execution,lifetime});
  await audit(db,{actorId:g.service_id,serviceId:g.service_id,workspaceId:g.workspace_id,projectId:g.project_id,operation:'service.execution.start',resource:row.id,decision:'allowed',correlationId:crypto.randomUUID(),payload:{status:'issued'}});
  return {executionId:row.id,token};
 });
}
module.exports={SERVICE_ACTIONS,create,grant,revoke,start};
