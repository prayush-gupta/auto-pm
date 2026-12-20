'use strict';
const {stages}=require('./state.cjs'),{uuid}=require('../n8n-lifecycle.cjs');
async function history(db,projectId,{runId,stage,before='9223372036854775807'}){
 if(!uuid.test(runId||'')||!stages.includes(stage)||!/^\d{1,19}$/.test(before))throw Error('Select a valid Foundation step and activity cursor.');
 return (await db.query(`WITH RECURSIVE attempts AS (
  SELECT a.id FROM pm_planning.bootstrap_attempts a JOIN pm_planning.bootstrap_runs r ON r.id=a.run_id
  WHERE r.project_id=$1 AND r.id=$2 AND a.stage=$3
 ), artifacts AS (
  SELECT b.id,b.logical_id,b.content FROM pm_planning.bootstrap_artifacts b JOIN attempts a ON a.id=b.attempt_id
 ), proposals AS (
  SELECT p.id FROM pm_proposal.runs p JOIN artifacts b ON b.content->>'proposalId'=p.id::text
  WHERE b.logical_id='epic-plan' AND p.project=$1
  UNION
  SELECT p.id FROM pm_proposal.runs p JOIN proposals parent ON p.parent=parent.id WHERE p.project=$1
 ), operations AS (
  SELECT id FROM pm_workspace.lifecycle_operations WHERE project=$1 AND kind='project-bootstrap'
   AND input->>'runId'=$2::text AND input->>'stage'=$3
 )
 SELECT e.id,e.at,e.actor,e.action,e.detail FROM pm_workspace.events e
 WHERE e.project=$1 AND e.id<$4 AND (
  e.detail->>'operationId' IN (SELECT id::text FROM operations)
  OR e.detail->>'proposalId' IN (SELECT id::text FROM proposals)
  OR e.detail->>'runId' IN (SELECT id::text FROM proposals)
  OR EXISTS (SELECT 1 FROM artifacts b WHERE e.detail->'artifacts' ? b.id::text)
  OR (e.detail->>'runId'=$2::text AND (e.detail->>'stage'=$3 OR e.detail->'stages' ? $3))
 ) ORDER BY e.id DESC LIMIT 100`,[projectId,runId,stage,before])).rows;
}

function planChanges(before,after){
 const kind=after.stories?'Story':'Epic',old=[...(before.stories||before.epics||[])],next=[...(after.stories||after.epics||[])],changes=[];
 const text=item=>[item.outcome||item.purpose,...(item.scope||[])].filter(Boolean).join('\n');
 const title=item=>item.title.trim().toLowerCase();
 // Match unchanged duplicates first, then pair remaining items by title.
 for(let i=next.length-1;i>=0;i--){const index=old.findIndex(item=>title(item)===title(next[i])&&text(item)===text(next[i]));if(index>=0){old.splice(index,1);next.splice(i,1);}}
 for(const item of next){
  const index=old.findIndex(prior=>title(prior)===title(item));
  if(index>=0){const prior=old.splice(index,1)[0];changes.push({title:kind+' updated: '+item.title,before:text(prior),after:text(item)});}
  else changes.push({title:kind+' added: '+item.title,before:'',after:text(item)});
 }
 for(const item of old)changes.push({title:kind+' removed: '+item.title,before:text(item),after:''});
 const assumptions=output=>new Set([...(output.uncertainty||[]),...(output.stories||output.epics||[]).flatMap(item=>item.uncertainty||[])].filter(issue=>issue.approvalRequired).map(issue=>issue.issue.trim()));
 const a=assumptions(before),b=assumptions(after);
 for(const issue of a)if(!b.has(issue))changes.push({title:'Assumption removed from review',before:issue,after:''});
 for(const issue of b)if(!a.has(issue))changes.push({title:'Assumption added for review',before:'',after:issue});
 return changes;
}
function feedbackEntries(run){
 const history=run.snapshot.reviewHistory||[];
 return history.map((request,index)=>{
  const next=history[index+1],result=next?.output||(run.state==='complete'?run.output:null);
  const status=result?'Revised plan ready for review':run.state==='failed'?'Revision failed: '+(run.progress?.error||'See the current step for details.'):run.state==='running'?'Revision in progress':'Revision queued';
  return {id:request.requestKey||String(index),at:request.at,actor:request.actor,action:'Feedback submitted',detail:{reason:request.reason,status,changes:result?planChanges(request.output,result):[],hasResult:!!result}};
 }).sort((a,b)=>new Date(b.at)-new Date(a.at));
}
async function requestedChanges(db,projectId,{runId,proposalId}){
 if(!uuid.test(runId||'')||!uuid.test(proposalId||''))throw Error('Select the current delivery planning review.');
 const result=await db.query(`WITH RECURSIVE proposals AS (
  SELECT p.id FROM pm_proposal.runs p JOIN pm_planning.bootstrap_artifacts b ON b.content->>'proposalId'=p.id::text
   JOIN pm_planning.bootstrap_attempts a ON a.id=b.attempt_id JOIN pm_planning.bootstrap_runs r ON r.id=a.run_id
  WHERE r.project_id=$1 AND r.id=$2 AND a.stage='epic_planning' AND b.logical_id='epic-plan' AND p.project=$1
  UNION SELECT p.id FROM pm_proposal.runs p JOIN proposals parent ON p.parent=parent.id WHERE p.project=$1
 ) SELECT p.* FROM pm_proposal.runs p JOIN proposals scope ON scope.id=p.id WHERE p.id=$3 AND p.project=$1`,[projectId,runId,proposalId]);
 if(!result.rows[0])throw Error('This feedback history does not belong to the current Foundation run.');
 return feedbackEntries(result.rows[0]);
}
async function deliveryReview(db,projectId,scope){
 // Validate proposal ownership through the Foundation artifact ancestry first.
 const feedback=await requestedChanges(db,projectId,scope);
 const events=await history(db,projectId,{runId:scope.runId,stage:'epic_planning'});
 const operations=(await db.query(`SELECT id,actor,state,dispatch_after,started_at,result
  FROM pm_workspace.lifecycle_operations WHERE project=$1 AND kind='project-bootstrap'
   AND input->>'runId'=$2 AND input->>'stage'='epic_planning'
  ORDER BY dispatch_after DESC LIMIT 100`,[projectId,scope.runId])).rows;
 const proposal=(await db.query('SELECT approval,revision FROM pm_proposal.runs WHERE id=$1 AND project=$2',[scope.proposalId,projectId])).rows[0];
 const entries=events.filter(e=>e.action!=='Requested delivery planning changes'&&!(e.action==='Foundation step failed'&&operations.some(o=>o.id===e.detail?.operationId))).map(e=>e.action==='Recorded approved planning context in Outline'?{...e,action:'Plan approved',detail:{...e.detail,message:'Approved planning assumptions and proposal revision '+e.detail.revision}}:e);
 if(proposal?.approval&&!entries.some(e=>e.action==='Plan approved'&&e.detail.revision===proposal.approval.revision))entries.push({id:'approval:'+scope.proposalId+':'+proposal.approval.revision,at:proposal.approval.at,actor:proposal.approval.actor,action:'Plan approved',detail:{revision:proposal.approval.revision,message:'Plan approval saved.'}});
 for(const operation of operations){
  const result=operation.result||{},outcome=result.continuation?.status||result.status;
  entries.push({id:'operation:'+operation.id,at:operation.started_at||operation.dispatch_after,actor:operation.actor,
   action:operation.state==='failed'?'Delivery failed':operation.state==='running'?'Delivery running':operation.state==='queued'?'Delivery queued':outcome==='awaiting_decision'?'Plan ready for review':'Delivery operation completed',
   detail:{operationId:operation.id,status:operation.state,...(result.error?{error:result.error}:{}),...(outcome?{message:outcome.replace(/_/g,' ')}:{})}});
 }
 return [...entries,...feedback.map(e=>({...e,id:'feedback:'+e.id}))].sort((a,b)=>new Date(b.at)-new Date(a.at)||String(b.id).localeCompare(String(a.id)));
}
module.exports={history,requestedChanges,deliveryReview,feedbackEntries,planChanges};
