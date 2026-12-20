'use strict';
// Read only the current authoring lineage. Tracker inventory and reset proposal
// history are never substitutes for a new Foundation delivery plan.
async function load(db,project){
 const engine=require('./engine.cjs'),verified=require('./verified-plan.cjs');
 let root=null;
 if(project.content.bootstrap?.runId){
  const plan=await require('../bootstrap/state.cjs').approved(db,project.id,'development-plan');
  if(!plan)return {planningReview:null,planningState:'development_plan_required'};
  root=(await db.query("SELECT * FROM pm_proposal.runs WHERE project=$1 AND stage='epics' AND snapshot->>'bootstrapPlanId'=$2 AND NOT(snapshot ? 'foundationReset') ORDER BY created_at DESC,id DESC LIMIT 1",[project.id,plan.id])).rows[0];
  if(!root||root.state!=='complete'||root.approval?.revision!==root.revision)return {planningReview:null,planningState:'epic_review_required'};
  await engine.fresh(db,root);
 }
 const consolidated=(await db.query("SELECT * FROM pm_proposal.runs WHERE project=$1 AND stage='consolidation' AND NOT(snapshot ? 'foundationReset') AND ($2::uuid IS NULL OR parent=$2) ORDER BY created_at DESC,id DESC LIMIT 1",[project.id,root?.id||null])).rows[0];
 if(!consolidated||consolidated.state!=='complete'||consolidated.approval?.revision!==consolidated.revision)return {planningReview:null,planningState:'story_planning_required'};
 const {parent,plans,validation}=await verified.load(db,consolidated.id);
 return {planningReview:{id:parent.id,revision:parent.revision,output:parent.output,approval:parent.approval,plans:plans.map(plan=>({id:plan.id,state:plan.state,revision:plan.revision,output:plan.output,approval:plan.approval,epic_id:plan.snapshot.epic.id,approvalCurrent:validation.executable&&verified.approved(plan,validation),publicationVerified:validation.executable&&verified.approved(plan,validation)&&plan.approval?.publication?.deliveryRevision===validation.revision})),deliveryValidation:validation},planningState:'current',bootstrapRunId:project.content.bootstrap?.runId||null};
}
module.exports={load};
