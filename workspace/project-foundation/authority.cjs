'use strict';
const {transaction,snapshot}=require('../iam/transaction.cjs');
const {evaluate,authentication}=require('../iam/policy.cjs');
const {read,persist}=require('./service.cjs');
const {check,digest}=require('./revision.cjs');

function permit(auth,row,operation,actor,review){
 const decision=evaluate(auth,{operation,scope:{workspaceId:row.workspace_id},version:review?.version,
  resource:review&&{...review,workspaceId:row.workspace_id}});
 if(auth.identity?.id!==actor||auth.identity.type!=='human'||auth.serviceAuthority||
    authentication(auth,false)||!decision.allowed)
  throw Object.assign(Error('Current human Project permission required for '+operation),{status:403});
 return {actor,operation,review,assignment:decision.assignmentId,version:auth.identity.version};
}
async function locked({pool,id,context,load},run){
 return transaction(pool,async db=>{
  await db.query("SELECT pg_advisory_xact_lock_shared(hashtextextended('iam:administration',0))");
  const row=await read(db,id,true);
  check(!row.state.migrationPending,'Review Project migration before execution');
  const actor=context?.actorId;
  const auth=actor&&await load(context)(db,actor);
  function grant(operation,review){
   const pin=permit(auth,row,operation,actor,review);
   return {...pin,sessionHash:digest(context.sessionId)};
  }
  if(actor)grant('projects.create');
  const save=(type,detail,by=actor)=>persist(db,id,by,row.version,row.state,{type,...detail});
  return run({db,id,row,state:row.state,actor,grant,save});
 });
}
// Bind queued work to the original human and assignment. Session cookies and
// session identifiers never enter the manager-visible projection or journal.
async function recheck(db,row,pin){
 const {rows:[session]}=await db.query(`SELECT id FROM iam.sessions WHERE user_id=$1
  AND revoked_at IS NULL AND expires_at>now()
  AND encode(sha256(convert_to(to_json(id::text)::text,'UTF8')),'hex')=$2`,[pin.actor,pin.sessionHash]);
 check(session,'Project execution session expired or revoked');
 const auth=await snapshot(db,pin.actor,session.id);
 const current=permit(auth,row,pin.operation,pin.actor,pin.review);
 check(pin.assignment===current.assignment&&pin.version===current.version,'Project permissions changed');
}
async function ownership(db,id,repositoryId){
 const {rows:[repo]}=await db.query('SELECT registration_id::text AS generation FROM pm_workspace.project_repositories WHERE project=$1 AND repository_id=$2',[id,repositoryId]);
 check(repo,'Repository is no longer owned by this Project');
 return repo.generation;
}
function currentWork(state,id,workId){
 const work=state.work.find(w=>w.id===workId&&w.projectId===id);
 check(work&&state.components.some(c=>c.key===work.key&&c.revision===work.revision),'Missing or superseded Project work');
 return work;
}
function dependencyPins(state,work){
 const seen=new Set([work.key]),pins=[];
 function visit(key){
  check(!seen.has(key),'Cyclic Project dependencies');
  const component=state.components.find(c=>c.key===key);
  check(component,'Unknown Project dependency '+key);
  const dep=state.work.find(w=>w.key===key&&w.revision===component.revision);
  if(!dep&&component.adopted)return;
  check(dep?.projectId===work.projectId&&dep.status==='verified'&&dep.evidence?.accepted&&
   dep.evidence.projectId===work.projectId&&dep.evidence.workId===dep.id&&dep.evidence.qa?.verified===true&&
   dep.evidence.gate2?.status==='approved'&&dep.evidence.gate2.head_sha===dep.evidence.integration_sha&&
   dep.evidence.evidenceRevision&&!dep.evidence.invalidated&&dep.evidence.validUntil>Date.now(),
   'Verify dependency '+key+' before execution');
  seen.add(key);
  for(const child of dep.dependencies||[])visit(child);
  seen.delete(key);
  pins.push([dep.id,dep.evidence.evidenceRevision]);
 }
 for(const key of work.dependencies||[])visit(key);
 return pins;
}
async function reviewScope(db,row,author,version){
 const {rows}=await db.query(`SELECT DISTINCT a.user_id FROM iam.role_assignments a
 JOIN iam.capability_grants g ON g.assignment_id=a.id
 WHERE a.workspace_id=$1 AND a.scope='workspace' AND a.role='project_manager'
 AND a.revoked_at IS NULL AND g.revoked_at IS NULL AND g.capability='approval.decide' AND a.user_id<>$2`,
 [row.workspace_id,author]);
 check(rows.length,'Assign a separate workspace Project manager with approval capability');
 return {reviewers:rows.map(r=>r.user_id),submitterId:author,version};
}
module.exports={reviewScope,locked,recheck,ownership,currentWork,dependencyPins};
