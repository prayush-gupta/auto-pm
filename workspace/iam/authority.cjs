'use strict';
const {snapshot,transaction}=require('./transaction.cjs');
const {authentication}=require('./policy.cjs');
function loader(pool,{refreshProvider}={}) {
 return async function load(db,claims) {
  const read=async connection=>{
   const revoked=(await connection.query(`SELECT 1 FROM iam.revocations WHERE token_id=$1 OR execution_id=$2 OR key_id=$3 LIMIT 1`,[claims.jti,claims.executionId,claims.kid])).rowCount;
   if(revoked)return {valid:false};
   const row=(await connection.query(`SELECT e.*,u.lifecycle AS user_status,u.authorization_version AS current_version,
    s.lifecycle AS service_status,s.identity_type AS service_type,p.enabled AS policy_enabled,p.version AS current_policy_version,p.actions AS current_agent_actions,pp.enabled AS project_policy_enabled,pp.version AS current_project_policy_version,pp.actions AS current_project_actions,pp.integration_actions AS current_integration_actions
    FROM iam.execution_authorizations e JOIN pm_workspace.users u ON u.identity_id=e.user_id
    JOIN pm_workspace.users s ON s.identity_id=e.service_id JOIN iam.agent_policies p ON p.id=e.policy_id
    AND p.service_id=e.service_id AND p.workspace_id=e.workspace_id AND p.project_id=e.project_id
    JOIN iam.project_execution_policies pp ON pp.project_id=e.project_id AND pp.workspace_id=e.workspace_id
    WHERE e.id=$1 FOR SHARE OF e,u,s,p,pp`,[claims.executionId])).rows[0];
   if(!row||row.project_policy_enabled!==true||String(row.project_policy_version)!==String(row.current_project_policy_version)||row.revoked_at||require('../timeout-policy.cjs').timestamp(row.expires_at)<=Date.now()||row.user_status!=='active'||row.service_status!=='active'||
    !['service','agent'].includes(row.service_type)||row.policy_enabled!==true||String(row.policy_version)!==String(row.current_policy_version)||
    String(row.authorization_version)!==String(row.current_version)||String(row.authorization_version)!==String(claims.authorizationVersion)||
    row.user_id!==claims.userId||row.service_id!==claims.serviceId||row.workspace_id!==claims.workspaceId||row.project_id!==claims.projectId)return {valid:false};
   let state=await snapshot(connection,row.user_id,row.session_id);
   if(row.service_grant_id){
    const grant=(await connection.query('SELECT * FROM iam.service_grants WHERE id=$1 FOR SHARE',[row.service_grant_id])).rows[0];
    if(!grant||grant.revoked_at||require('../timeout-policy.cjs').timestamp(grant.expires_at)<=Date.now()||grant.service_id!==row.user_id||row.user_id!==row.service_id||
     grant.workspace_id!==row.workspace_id||grant.project_id!==row.project_id||String(grant.version)!==String(row.service_grant_version)||row.session_id)return {valid:false};
    state.serviceAuthority={valid:true,serviceId:grant.service_id,workspaceId:grant.workspace_id,projectId:grant.project_id,expiresAt:require('../timeout-policy.cjs').timestamp(grant.expires_at)};
    state.serviceActions=grant.actions;
    if(row.actions.some(a=>!grant.actions.includes(a))||row.resources.some(r=>!grant.resources.includes(r)))return {valid:false};
   }else{
    if(!row.session_id||state.identity.type!=='human'||process.env.AUTO_PM_IAM_MODE==='enforce'&&typeof refreshProvider!=='function')return {valid:false};
    if(refreshProvider)state.session=await refreshProvider(connection,state.session,{actorId:row.user_id,sessionId:row.session_id});
   }
   if(authentication(state,false))return {valid:false};
   return {valid:true,snapshot:state,execution:{id:row.id,userId:row.user_id,serviceId:row.service_id,workspaceId:row.workspace_id,
    projectId:row.project_id,sessionId:row.session_id,expiresAt:require('../timeout-policy.cjs').timestamp(row.expires_at),authorizationVersion:Number(row.authorization_version),serviceActive:true,
    actions:row.actions,resources:row.resources,agentActions:row.agent_actions.filter(a=>row.current_agent_actions.includes(a)),
    projectActions:row.project_actions.filter(a=>row.current_project_actions.includes(a)),integrationActions:row.integration_actions.filter(a=>row.current_integration_actions.includes(a))}};
  };
  return db?read(db):transaction(pool,read);
 };
}
module.exports={loader};
