'use strict';
const crypto=require('node:crypto');
const {authorized,transaction}=require('./transaction.cjs');
const {evaluate,RULES}=require('./policy.cjs');
const {issue,AUDIENCES}=require('./tokens.cjs');
const {append,hash}=require('./audit.cjs');
const FUNCTIONAL=new Set(['content.view','plans.edit','requirements.generate','requirements.edit','documents.generate','documents.edit','artifacts.publish','approval.submit',
 'reviews.view','execution.summary','execution.output','execution.functional.start','development.execute','execution.control','clarification.functional.answer','clarification.review.answer','qa.execute','review.history']);
async function startHuman(pool,context,{projectId,policyId,actions,resources,requestKey,audience='auto-pm:n8n',resolveResource,refreshProvider,privateKey,kid,audit=append}){
 if(typeof refreshProvider!=='function'||typeof resolveResource!=='function'||!AUDIENCES.includes(audience)||
  !Array.isArray(actions)||!actions.length||actions.length>30||actions.some(a=>!FUNCTIONAL.has(a)||!RULES[a])||new Set(actions).size!==actions.length||
  !Array.isArray(resources)||!resources.length||resources.length>100||resources.some(r=>typeof r!=='string'||!r||r.length>200)||new Set(resources).size!==resources.length||
  typeof requestKey!=='string'||!/^[-A-Za-z0-9_:]{16,190}$/.test(requestKey))throw Error('Explicit scoped human execution request required');
 const project=await transaction(pool,async db=>(await db.query('SELECT workspace_id FROM pm_workspace.features WHERE id=$1',[projectId])).rows[0]);
 if(!project?.workspace_id)throw Error('Project scope unavailable');
 const scope={projectId,workspaceId:project.workspace_id};
 return authorized(pool,context,{operation:'content.view',scope},async(db,state)=>{
  if(state.identity.type!=='human')throw Error('Human session required');
  await db.query("SELECT pg_advisory_xact_lock(hashtextextended('iam:execution-start:'||$1||':'||$2,0))",[context.actorId,requestKey]);
  const currentProject=(await db.query('SELECT iam.lock_project_scope($1) AS workspace_id',[projectId])).rows[0];
  if(currentProject?.workspace_id!==scope.workspaceId)throw Error('Project workspace changed');
  const policy=(await db.query(`SELECT p.*,u.lifecycle,u.identity_type,u.protected_recovery FROM iam.agent_policies p
   JOIN pm_workspace.users u ON u.identity_id=p.service_id WHERE p.id=$1 FOR SHARE OF p,u`,[policyId])).rows[0];
  const projectPolicy=(await db.query('SELECT * FROM iam.project_execution_policies WHERE project_id=$1 FOR SHARE',[projectId])).rows[0];
  if(!policy?.enabled||policy.project_id!==projectId||policy.workspace_id!==scope.workspaceId||policy.lifecycle!=='active'||policy.protected_recovery||
   !['service','agent'].includes(policy.identity_type)||!projectPolicy?.enabled||projectPolicy.workspace_id!==scope.workspaceId||
   actions.some(a=>!policy.actions.includes(a)||!projectPolicy.actions.includes(a)||!projectPolicy.integration_actions.includes(a)))throw Error('Current agent project or integration policy denied');
  for(const operation of actions)for(const id of resources){
   const resource=await resolveResource(db,{projectId,resourceId:id,operation});
   if(resource?.id!==id||!evaluate(state,{operation,scope,resource,version:resource?.version}).allowed)throw Error('Current identity resource authority denied');
  }
  const fingerprint=hash({projectId,policyId,actions,resources});
  const receipt=(await db.query('SELECT * FROM iam.execution_requests WHERE actor_id=$1 AND request_key=$2',[context.actorId,requestKey])).rows[0];
  if(receipt&&receipt.request_hash!==fingerprint)throw Error('Conflicting execution request replay');
  let row=receipt?(await db.query('SELECT * FROM iam.execution_authorizations WHERE id=$1',[receipt.execution_id])).rows[0]:null;
  if(receipt&&(!row||row.user_id!==context.actorId||row.service_id!==policy.service_id||row.project_id!==projectId||row.workspace_id!==scope.workspaceId||row.policy_id!==policyId||row.revoked_at||require('../timeout-policy.cjs').timestamp(row.expires_at)<=Date.now()||Number(row.authorization_version)!==Number(state.identity.version)||String(row.policy_version)!==String(policy.version)||String(row.project_policy_version)!==String(projectPolicy.version)||row.session_id!==context.sessionId))throw Error('Prior execution no longer authorized');
  if(!receipt){
   row=(await db.query(`INSERT INTO iam.execution_authorizations(user_id,service_id,workspace_id,project_id,authorization_version,actions,resources,agent_actions,project_actions,integration_actions,expires_at,session_id,policy_id,policy_version,project_policy_version)
    VALUES($1,$2,$3,$4,$5,$6,$7,$6,$6,$6,$8::timestamptz,$9,$10,$11,$12) RETURNING *`,
    [context.actorId,policy.service_id,scope.workspaceId,projectId,state.identity.version,JSON.stringify(actions),JSON.stringify(resources),new Date(Math.min(state.session.expiresAt,+require('../timeout-policy.cjs').date('security.execution'))),context.sessionId,policyId,policy.version,projectPolicy.version])).rows[0];
   await db.query('INSERT INTO iam.execution_requests(actor_id,request_key,request_hash,execution_id) VALUES($1,$2,$3,$4)',[context.actorId,requestKey,fingerprint,row.id]);
  }
  const token=issue({privateKey,kid,audience,lifetime:Math.min(300,Math.floor((require('../timeout-policy.cjs').timestamp(row.expires_at)-Date.now())/1000)),execution:{executionId:row.id,userId:context.actorId,serviceId:policy.service_id,workspaceId:scope.workspaceId,projectId,authorizationVersion:Number(state.identity.version),actions,resources}});
  await audit(db,{actorId:context.actorId,serviceId:policy.service_id,workspaceId:scope.workspaceId,projectId,operation:'execution.authorize',resource:row.id,decision:'allowed',correlationId:crypto.randomUUID(),payload:{status:receipt?'reissued':'created'}});
  return {executionId:row.id,token};
 },{refreshProvider});
}
module.exports={FUNCTIONAL,startHuman};
