'use strict';
const {transaction,snapshot}=require('./transaction.cjs');
const {evaluate}=require('./policy.cjs');
async function load(db,projectId,kind,id,{lock=false}={}) {
 const row=(await db.query(`SELECT r.*,p.workspace_id FROM iam.resource_responsibilities r
  JOIN pm_workspace.features p ON p.id=r.project_id WHERE r.project_id=$1 AND r.kind=$2 AND r.resource_id=$3 ${lock?'FOR UPDATE OF r':'FOR SHARE OF r'}`,[projectId,kind,id])).rows[0];
 if(!row)throw Error('Resource responsibility unavailable');
 return {id:row.resource_id,kind,projectId:row.project_id,workspaceId:row.workspace_id,version:row.version,
  initiatorId:row.initiator_id,submitterId:row.submitter_id,executionIdentityId:row.execution_identity_id,
  ownerId:row.owner_id,authorIds:row.authors,assigneeIds:row.assignees,reviewers:row.reviewers,approvedVersion:row.approved_version};
}
async function decide(pool,context,{projectId,kind,id,version,decision,refreshProvider,audit,correlationId}) {
 if(!['approve','reject'].includes(decision))throw Error('Invalid review decision');
 return transaction(pool,async db=>{
  // Same global ordering as lifecycle/membership prevents approval/revoke races.
  await db.query("SELECT pg_advisory_xact_lock(hashtextextended('iam:administration',0))");
  const state=await snapshot(db,context.actorId,context.sessionId);
  if(refreshProvider)state.session=await refreshProvider(db,state.session,context);
  const resource=await load(db,projectId,kind,id,{lock:true});
  const result=evaluate(state,{operation:'approval.decide',scope:resource,resource,version});
  if(!result.allowed)throw Object.assign(Error('Review denied'),{code:'IAM_DENIED',reason:result.reason});
  await db.query(`INSERT INTO iam.resource_decisions(project_id,kind,resource_id,version,actor_id,decision) VALUES($1,$2,$3,$4,$5,$6)`,[projectId,kind,id,version,context.actorId,decision]);
  await db.query('UPDATE iam.resource_responsibilities SET approved_version=$4 WHERE project_id=$1 AND kind=$2 AND resource_id=$3',[projectId,kind,id,decision==='approve'?version:null]);
  await audit(db,{actorId:context.actorId,projectId,workspaceId:resource.workspaceId,operation:'approval.decide',resource:id,decision,correlationId,payload:{version}});
  return {decision,version};
 });
}
async function materialChange(db,{projectId,kind,id,version,authorId}) {
 const old=await load(db,projectId,kind,id,{lock:true});
 if(old.version===version)throw Error('Material change requires a new exact version');
 await db.query(`UPDATE iam.resource_responsibilities SET version=$4,approved_version=NULL,authors=array(SELECT DISTINCT unnest(authors||ARRAY[$5::uuid]))
 WHERE project_id=$1 AND kind=$2 AND resource_id=$3`,[projectId,kind,id,version,authorId]);
}
module.exports={load,decide,materialChange};
