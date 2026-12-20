'use strict';
const engine=require('../planning-v2/engine.cjs'),{hash,projectTransaction}=require('../planning-modes.cjs');
const {uuid}=require('../n8n-lifecycle.cjs');
async function requestChanges(pool,projectId,actor,input,submit){
 const reason=String(input.reason||'').trim();
 if(!reason||reason.length>2000)throw Error('Describe the requested changes in 1–2000 characters.');
 if(!uuid.test(input.requestKey||''))throw Error('A feedback request key is required.');
 return projectTransaction(pool,async db=>{
  await db.query('SELECT id FROM pm_workspace.features WHERE id=$1 FOR UPDATE',[projectId]);
  const operationInput={runId:input.runId,stage:'epic_planning',developmentPlanning:true,deliveryOnly:true,deliveryGeneration:input.requestKey,reviewRunId:input.proposalId,feedbackHash:hash([input.revision,reason])};
  const replay=(await db.query("SELECT input FROM pm_workspace.lifecycle_operations WHERE project=$1 AND actor=$2 AND kind='project-bootstrap' AND request_key=$3",[projectId,actor,input.requestKey])).rows[0];
  if(replay){if(hash(replay.input)!==hash(operationInput))throw Error('Feedback request key was already used.');return submit(projectId,actor,'project-bootstrap',input.requestKey,operationInput,db);}
  if((await db.query("SELECT 1 FROM pm_workspace.lifecycle_operations WHERE project=$1 AND state IN ('queued','running') LIMIT 1",[projectId])).rowCount)throw Error('Wait for the current operation to finish before requesting changes.');
  const owner=(await db.query("SELECT a.* FROM pm_planning.bootstrap_attempts a JOIN pm_planning.bootstrap_runs r ON r.id=a.run_id WHERE r.project_id=$1 AND r.id=$2 AND a.stage='epic_planning' ORDER BY a.attempt DESC LIMIT 1 FOR UPDATE OF a",[projectId,input.runId])).rows[0];
  if(owner?.error?.reset||(owner?.progress?.deliveryDecision?.runId||owner?.progress?.deliveryDrafts?.consolidationId)!==input.proposalId)throw Error('Select the current Step 5 planning review.');
  if(!(await db.query('SELECT pg_try_advisory_xact_lock(hashtext($1)) AS ok',['run:'+input.proposalId])).rows[0].ok)throw Error('The plan is currently being revised.');
  const r=await engine.run(db,input.proposalId);await engine.fresh(db,r);
  if(r.project!==projectId||!['stories','consolidation'].includes(r.stage)||r.state!=='complete'||r.revision!==input.revision)throw Error('The plan changed. Review the current revision before requesting changes.');
  const published=await db.query(`WITH RECURSIVE descendants AS (SELECT id FROM pm_proposal.runs WHERE id=$1 UNION ALL SELECT r.id FROM pm_proposal.runs r JOIN descendants d ON r.parent=d.id) SELECT 1 FROM pm_proposal.receipts WHERE run IN (SELECT id FROM descendants) LIMIT 1`,[r.id]);
  if(published.rowCount&&r.output?.pipeline!=='work-first-v1')throw Error('Published work requires reconciliation before its plan can be changed.');
  const feedback={reason,actor,revision:r.revision,at:new Date().toISOString(),requestKey:input.requestKey};
  const snapshot={...r.snapshot,...(published.rowCount?{amendmentBase:{id:r.id,revision:r.revision,output:r.output}}:{}),reviewFeedback:feedback,reviewHistory:[...(r.snapshot.reviewHistory||[]),{...feedback,output:r.output,approval:r.approval}]};
  await db.query("UPDATE pm_proposal.runs SET snapshot=$2,state='queued',approval=NULL,progress=$3 WHERE id=$1",[r.id,snapshot,{stage:'Changes requested',feedback:reason}]);
  await db.query("UPDATE pm_planning.bootstrap_attempts SET progress=progress-'deliveryDecision'-'deliveryDrafts',error=NULL WHERE id=$1",[owner.id]);
  await db.query('INSERT INTO pm_workspace.events(project,actor,action,detail) VALUES($1,$2,$3,$4)',[projectId,actor,'Requested delivery planning changes',{runId:input.runId,proposalId:r.id,revision:r.revision,reason}]);
  return submit(projectId,actor,'project-bootstrap',input.requestKey,operationInput,db);
 });
}
module.exports={requestChanges};
