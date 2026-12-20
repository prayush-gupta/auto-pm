'use strict';
const {authorized}=require('./transaction.cjs');
const {SERVICE_ACTIONS}=require('./services.cjs');
const {append}=require('./audit.cjs');
const crypto=require('node:crypto');
async function configure(pool,context,{projectId,workspaceId,actions,integrationActions,enabled,expectedVersion,refreshProvider,audit=append}){
 const valid=list=>Array.isArray(list)&&new Set(list).size===list.length&&list.every(a=>SERVICE_ACTIONS.has(a)||['artifacts.publish','approval.submit','plans.edit'].includes(a));
 if(!valid(actions)||!valid(integrationActions)||typeof enabled!=='boolean'||!Number.isSafeInteger(expectedVersion)||expectedVersion<0)throw Error('Explicit bounded execution policy required');
 return authorized(pool,context,{operation:'ai.policy.configure'},async db=>{
  const project=(await db.query('SELECT iam.lock_project_scope($1) AS workspace_id',[projectId])).rows[0];
  if(project?.workspace_id!==workspaceId)throw Error('Foreign policy workspace');
  const prior=(await db.query('SELECT version FROM iam.project_execution_policies WHERE project_id=$1 FOR UPDATE',[projectId])).rows[0];
  if(Number(prior?.version??0)!==expectedVersion)throw Error('Execution policy version conflict');
  const row=(await db.query(`INSERT INTO iam.project_execution_policies(project_id,workspace_id,actions,integration_actions,enabled,version,authorized_by)
   VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT(project_id) DO UPDATE SET actions=excluded.actions,integration_actions=excluded.integration_actions,enabled=excluded.enabled,
   version=excluded.version,authorized_by=excluded.authorized_by,updated_at=now() RETURNING version`,[projectId,workspaceId,JSON.stringify(actions),JSON.stringify(integrationActions),enabled,expectedVersion+1,context.actorId])).rows[0];
  await db.query('UPDATE iam.execution_authorizations SET revoked_at=coalesce(revoked_at,now()) WHERE project_id=$1',[projectId]);
  await db.query("SELECT pg_notify('iam_revocations',$1)",[JSON.stringify({projectId})]);
  await audit(db,{actorId:context.actorId,workspaceId,projectId,operation:'execution.policy.configure',resource:projectId,decision:'allowed',correlationId:crypto.randomUUID(),payload:{version:Number(row.version),status:enabled?'enabled':'disabled'}});
  return {version:Number(row.version),enabled};
 },{refreshProvider,exclusive:true});
}
module.exports={configure};
