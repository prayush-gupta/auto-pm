'use strict';
const {evaluate}=require('./policy.cjs');
const {sanitize}=require('./audit.cjs');
const {transaction}=require('./transaction.cjs');
async function exportAudit(pool,{actorId,scope,after=0,limit=500,loadSnapshot,audit,correlationId}) {
 if(!Number.isSafeInteger(after)||after<0||!Number.isSafeInteger(limit)||limit<1||limit>1000)throw Error('Invalid audit page');
 return transaction(pool,async db=>{
  const snapshot=await loadSnapshot(db,actorId);
  if(snapshot.identity.id!==actorId)throw Error('Actor mismatch');
  const decision=evaluate(snapshot,{operation:'audit.project.export',scope});if(!decision.allowed)throw Error('Audit export denied');
  const assignment=snapshot.assignments.find(a=>a.id===decision.assignmentId);
  // Scope predicates remain mandatory even when a caller omits scope identifiers.
  if(assignment.scope!=='platform'&&!scope?.workspaceId)throw Error('Missing audit scope');
  if(assignment.scope==='project'&&!scope?.projectId)throw Error('Missing project audit scope');
  const rows=(await db.query(`SELECT sequence,at,actor_id,service_id,workspace_id,project_id,operation,resource,decision,correlation_id,payload,event_hash
   FROM iam.audit_events WHERE sequence>$1 AND ($2::uuid IS NULL OR workspace_id=$2)
   AND ($3::uuid IS NULL OR project_id=$3) ORDER BY sequence LIMIT $4`,[after,scope?.workspaceId||null,scope?.projectId||null,limit])).rows;
  await audit(db,{actorId,workspaceId:scope?.workspaceId,projectId:scope?.projectId,operation:'audit.export',decision:'allowed',correlationId,payload:{count:rows.length}});
  return rows.map(row=>({...row,payload:sanitize(row.payload)}));
 });
}
module.exports={exportAudit};
