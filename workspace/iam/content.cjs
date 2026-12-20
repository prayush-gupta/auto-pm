'use strict';
// Trusted dispatch context only. Scope is taken from verified claims and the
// authoritative resource. Always use the same transaction as effects/receipts.
async function asContent(context,run,{controlRoles=['iam_provisioner']}={}){
 const db=context.db;if(!db)throw Error('Dispatch transaction required');
 const identity=(await db.query("SELECT current_user AS name,r.rolsuper,r.rolbypassrls,pg_has_role(current_user,'iam_application','USAGE') AS application,pg_has_role(current_user,'iam_worker','USAGE') AS worker,pg_has_role(current_user,'iam_provisioner','USAGE') AS provisioner FROM pg_roles r WHERE r.rolname=current_user")).rows[0],role=identity.name;
 const switchRole=identity.provisioner||!identity.application&&!identity.worker;
 const qualified=controlRoles.includes(role)||!identity.rolsuper&&!identity.rolbypassrls&&controlRoles.includes('iam_provisioner')&&identity.provisioner;
 if(switchRole&&!qualified)throw Error('Qualified control runtime required');
 try{
  if(switchRole)await db.query('SET LOCAL ROLE iam_worker');
  const {claims,resource}=context;
  await db.query(`SELECT set_config('iam.actor_id',$1,true),set_config('iam.workspace_id',$2,true),set_config('iam.project_id',$3,true),
   set_config('iam.execution_id',$4,true),set_config('iam.session_id',$5,true),set_config('iam.operation',$6,true),set_config('iam.resource_id',$7,true),set_config('iam.resource_kind',$8,true),set_config('iam.resource_version',$9,true)`,
   [claims.userId,claims.workspaceId,claims.projectId,claims.executionId,context.execution?.sessionId||'',context.operation,resource.id,resource.kind||'',String(resource.version??'')]);
  return await run(db);
 }finally{if(switchRole)await db.query('SET LOCAL ROLE "'+role.replaceAll('"','""')+'"');}
}
module.exports={asContent};
