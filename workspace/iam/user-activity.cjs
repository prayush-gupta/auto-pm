'use strict';
const {authorized}=require('./transaction.cjs');
const UUID=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
// User Access history is its own administrator view, not a raw security export.
async function read(pool,context,{userId=null,before=null,limit=50}={},options={}){
 userId=userId||null;before=before||null;
 if(userId&&!UUID.test(userId)||before&&!/^[1-9][0-9]*$/.test(before)||!Number.isSafeInteger(limit)||limit<1||limit>100)throw Object.assign(Error('Invalid activity page.'),{code:'IAM_VALIDATION'});
 return authorized(pool,context,{operation:'users.invite'},async db=>{
  const rows=(await db.query(`SELECT e.sequence AS id,e.at,e.operation,e.decision,e.payload,
   e.actor_id AS "actorId",actor.login AS "actorName",target.identity_id AS "userId",target.login AS "userName",
   a.role,a.scope,a.project_id AS "projectId",p.name AS "projectName"
   FROM iam.audit_events e
   LEFT JOIN pm_workspace.users actor ON actor.identity_id=e.actor_id
   LEFT JOIN iam.role_assignments a ON a.id::text=e.payload->>'assignmentId'
   LEFT JOIN pm_workspace.users target ON target.identity_id::text=e.resource
     OR e.operation LIKE 'authentication.%' AND target.identity_id=e.actor_id
   LEFT JOIN pm_workspace.features p ON p.id=e.project_id
   WHERE (e.operation LIKE 'users.%' OR e.operation LIKE 'memberships.%'
     OR e.operation LIKE 'capabilities.%' OR e.operation IN ('authentication.login','authentication.logout'))
   AND ($1::uuid IS NULL OR target.identity_id=$1 OR e.actor_id=$1)
   AND ($2::bigint IS NULL OR e.sequence<$2)
   ORDER BY e.sequence DESC LIMIT $3`,[userId,before,limit+1])).rows;
  const more=rows.length>limit,events=rows.slice(0,limit);
  return {events,nextBefore:more?String(events.at(-1).id):null};
 },options);
}
module.exports={read};
