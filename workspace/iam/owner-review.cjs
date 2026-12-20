'use strict';
const {randomUUID}=require('node:crypto');

// Provision only at feature creation or explicit installation upgrade. A revoked
// capability still occupies its key and must never be reinstated by this default.
async function provisionOwnerApproval(db,{actor,workspaceId,featureId},audit){
 const {rows:[created]}=await db.query(`INSERT INTO iam.capability_grants(assignment_id,capability,granted_by)
  SELECT a.id,'approval.decide',s.first_owner_id
  FROM iam.installation_setup s
  JOIN iam.role_assignments a ON a.user_id=s.first_owner_id AND a.workspace_id=s.workspace_id
  JOIN pm_workspace.features f ON f.id=a.project_id AND f.workspace_id=a.workspace_id
  JOIN pm_workspace.users u ON u.identity_id=s.first_owner_id
  WHERE s.first_owner_id=$1 AND s.workspace_id=$2 AND a.project_id=$3
    AND u.identity_type='human' AND u.lifecycle='active' AND NOT u.protected_recovery
    AND a.role='project_manager' AND a.scope='project' AND a.granted_by=a.user_id AND a.revoked_at IS NULL
    AND EXISTS (SELECT 1 FROM iam.role_assignments admin WHERE admin.user_id=s.first_owner_id
      AND admin.scope='platform' AND admin.role='administrator' AND admin.revoked_at IS NULL)
    AND NOT EXISTS (SELECT 1 FROM pm_workspace.users other WHERE other.identity_type='human'
      AND NOT other.protected_recovery AND other.identity_id<>s.first_owner_id)
  ON CONFLICT(assignment_id,capability) DO NOTHING RETURNING assignment_id`,[actor,workspaceId,featureId]);
 if(!created)return false;
 const {rows:[user]}=await db.query('UPDATE pm_workspace.users SET authorization_version=authorization_version+1 WHERE identity_id=$1 RETURNING authorization_version',[actor]);
 const version=Number(user.authorization_version);
 await db.query("SELECT pg_notify('iam_revocations',$1)",[JSON.stringify({userId:actor,version})]);
 await audit(db,{actorId:actor,workspaceId,projectId:featureId,operation:'capabilities.grant',resource:actor,
  decision:'allowed',correlationId:randomUUID(),payload:{assignmentId:created.assignment_id,capability:'approval.decide',version,reasonCode:'single_owner_default'}});
 return true;
}
async function upgradeOwnerApprovals(db,audit){
 await db.query("SELECT pg_advisory_xact_lock(hashtextextended('iam:administration',0))");
 const {rows}=await db.query(`SELECT a.user_id AS actor,a.workspace_id AS "workspaceId",a.project_id AS "featureId"
  FROM iam.installation_setup s JOIN iam.role_assignments a ON a.user_id=s.first_owner_id AND a.workspace_id=s.workspace_id
  WHERE a.role='project_manager' AND a.scope='project' AND a.revoked_at IS NULL`);
 let count=0;
 for(const assignment of rows)if(await provisionOwnerApproval(db,assignment,audit))count++;
 return count;
}
module.exports={provisionOwnerApproval,upgradeOwnerApprovals};
