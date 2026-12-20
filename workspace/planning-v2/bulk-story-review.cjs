const engine=require('./engine.cjs');
const {hash}=require('../planning-modes.cjs');
const {review}=require('./story-review.cjs');
const approved=(run,story)=>run.approval?.revision===run.revision||run.approval?.planRevision===run.revision&&run.approval.items?.[story.id]===hash(story);
async function currentPlans(db,id){
 const parent=await engine.run(db,id);await engine.fresh(db,parent);
 if(parent.stage!=='consolidation'||parent.state!=='complete'||parent.approval?.revision!==parent.revision)throw Error('Approve the current consolidated Epics first');
 const rows=(await db.query("SELECT * FROM pm_proposal.runs WHERE parent=$1 AND stage='stories' AND snapshot->>'parentRevision'=$2 ORDER BY created_at DESC,id DESC",[id,parent.revision])).rows;
 const plans=parent.output.epics.map(epic=>{
  const run=rows.find(r=>r.snapshot.epic?.id===epic.id);
  if(!run||run.state!=='complete'||!run.output?.stories?.length)throw Error('Complete the current story plan for '+epic.title+' before approving all stories');
  return {epic,run};
 });
 for(const {run} of plans)await engine.fresh(db,run);
 const {validation}=await require('./verified-plan.cjs').load(db,id);
 return {parent,plans,validation};
}
async function preview(db,id){
 const {parent,plans,validation}=await currentPlans(db,id);
 return {validation,parentRevision:parent.revision,plans:plans.map(({epic,run})=>{
  const pending=run.output.stories.filter(s=>!(run.approval?.deliveryRevision===validation.revision&&approved(run,s)));
  return {id:run.id,revision:run.revision,epicId:epic.id,title:epic.title,total:run.output.stories.length,pending:pending.length,
   uncertainty:pending.length?[...(run.output.uncertainty||[]),...pending.flatMap(s=>s.uncertainty||[])]:[]};
 })};
}
async function approveAll(db,id,input,actor){
 await db.query('SELECT id FROM pm_proposal.runs WHERE id=$1 FOR UPDATE',[id]);
 const {parent,plans}=await currentPlans(db,id);
 await db.query('SELECT id FROM pm_proposal.runs WHERE id=ANY($1::uuid[]) ORDER BY id FOR UPDATE',[plans.map(p=>p.run.id)]);
 // Re-read after waiting for any individual edits or approvals to finish.
 const current=await currentPlans(db,id);
 if(input.parentRevision!==parent.revision||!Array.isArray(input.plans)||input.plans.length!==current.plans.length||new Set(input.plans.map(p=>p.id)).size!==input.plans.length||current.plans.some(({run})=>!input.plans.some(p=>p.id===run.id&&p.revision===run.revision)))throw Error('STALE: story plans changed. Reload the approval summary.');
 require('./verified-plan.cjs').assertExecutable(current.validation);
 const validation=current.validation;
 const pending=current.plans.map(({run})=>({run,stories:run.output.stories.filter(s=>!(run.approval?.deliveryRevision===validation.revision&&approved(run,s)))}));
 if(input.acceptUncertainty!==true&&pending.some(({run,stories})=>stories.length&&[...(run.output.uncertainty||[]),...stories.flatMap(s=>s.uncertainty||[])].some(u=>u.approvalRequired)))throw Error('Explicit assumption approval required');
 const results=[];
 for(const {run,stories} of pending)results.push(stories.length?await review(db,run.id,{action:'approve',revision:run.revision,storyIds:stories.map(s=>s.id),acceptUncertainty:input.acceptUncertainty===true},actor):run);
 return {plans:results,approvedCount:pending.reduce((n,p)=>n+p.stories.length,0),total:results.reduce((n,r)=>n+r.output.stories.length,0)};
}
module.exports={preview,approveAll};
