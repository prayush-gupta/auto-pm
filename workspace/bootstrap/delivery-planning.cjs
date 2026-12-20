'use strict';
const engine=require('../planning-v2/engine.cjs');
function reviewRequired(run,always=true){
 if(run.approval?.revision===run.revision)return null;
 const issues=[...(run.output.uncertainty||[]),...(run.output.epics||run.output.stories||[]).flatMap(item=>item.uncertainty||[])].filter(issue=>issue.approvalRequired);
 if(!always&&!run.snapshot?.reviewFeedback&&!issues.length)return null;
 return {status:'awaiting_decision',runId:run.id,revision:run.revision,stage:run.stage,issues,requiresAssumptionConsent:issues.length>0};
}
async function resolvePolicy(db,run,proposal){
 if(run.approval?.revision===run.revision)return run;
 const {output,resolved}=require('./delivery-review.cjs').resolveKnownPolicy(run,proposal.snapshot.foundationEpicId);
 if(!resolved.length)return run;
 const manifest=await require('./state.cjs').approved(db,run.project,'stack-manifest');
 if(!manifest||manifest.id!==proposal.snapshot.manifestId)throw Error('Foundation policy resolution requires the current approved architecture');
 const revision=require('../planning-modes.cjs').hash(output);
 const saved=(await db.query("UPDATE pm_proposal.runs SET output=$2,revision=$3,progress=progress||jsonb_build_object('policyResolutions',$4::jsonb) WHERE id=$1 AND revision=$5 AND approval IS NULL RETURNING *",[run.id,output,revision,JSON.stringify({issues:resolved,manifestId:manifest.id,policy:'Feature execution requires verified Foundation Ready',at:new Date().toISOString()}),run.revision])).rows[0];
 if(!saved)throw Error('Planning revision changed while checking Foundation policy; reload the decision.');
 return saved;
}
// Prepare drafts only. Publication requires the separate, explicit tracker publish action.
async function publish(pool,projectId,epicArtifact,actor,adapters={}){
 const db=await pool.connect();
 try{
  const locked=(await db.query('SELECT pg_try_advisory_lock(hashtext($1)) AS ok',['bootstrap-delivery:'+projectId])).rows[0].ok;
  if(!locked)throw Error('Foundation story planning is already running.');
  const proposal=await engine.run(db,epicArtifact.content.proposalId);
  await engine.fresh(db,proposal);
  if(proposal.project!==projectId||proposal.approval?.revision!==proposal.revision)throw Error('Approve the current Foundation Epic proposal before delivery planning.');
  const developmentPlan=await require('./state.cjs').approved(db,projectId,'development-plan');
  if(!developmentPlan||developmentPlan.id!==proposal.snapshot.bootstrapPlanId)throw Error('Review the current development plan before Story Planning.');
  let consolidated=(await db.query("SELECT * FROM pm_proposal.runs WHERE parent=$1 AND stage='consolidation' AND snapshot->>'parentRevision'=$2 ORDER BY created_at DESC LIMIT 1",[proposal.id,proposal.revision])).rows[0];
  if(consolidated)await require('./publication.cjs').verifyDevelopmentPlan(db,projectId,developmentPlan,adapters.outline);
  else consolidated=await engine.start(db,projectId,'consolidation',null,{id:proposal.id,revision:proposal.revision},{},adapters.outline);
  if(consolidated.parent!==proposal.id)throw Error('Epic proposal changed before Foundation consolidation.');
  consolidated=await require('../planning-v2/execute-or-join.cjs').executeOrJoin(db,consolidated.id,adapters.infer);
  if(consolidated.approval?.revision!==consolidated.revision)return {status:'awaiting_decision',runId:consolidated.id,revision:consolidated.revision,stage:'consolidation',issues:[],requiresAssumptionConsent:false,wholePlan:true};
  const results=(await db.query("SELECT id,revision FROM pm_proposal.runs WHERE parent=$1 AND stage='stories' AND snapshot->>'parentRevision'=$2 ORDER BY created_at,id",[consolidated.id,consolidated.revision])).rows.map(r=>({runId:r.id,revision:r.revision}));
  return {status:'drafts_ready',consolidationId:consolidated.id,stories:results};
 }finally{await db.query('SELECT pg_advisory_unlock(hashtext($1))',['bootstrap-delivery:'+projectId]).catch(()=>{});db.release();}
}
module.exports={publish,reviewRequired};
