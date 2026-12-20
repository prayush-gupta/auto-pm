const engine=require('./engine.cjs');
const {hash}=require('../planning-modes.cjs');
async function review(db,id,input,actor,record=require('./outline-records.cjs').recordApproval){
 const initial=await engine.run(db,id);
 if(initial.output?.pipeline==='work-first-v1')throw Error('Review and approve the complete master plan; stories are groomed individually after plan approval.');
 if(input.action==='edit')await db.query('SELECT pg_advisory_xact_lock(hashtext($1))',['publish-project:'+initial.project]);
 if(initial.parent)await db.query('SELECT id FROM pm_proposal.runs WHERE id=$1 FOR UPDATE',[initial.parent]);
 await db.query('SELECT id FROM pm_proposal.runs WHERE id=$1 FOR UPDATE',[id]);
 const r=await engine.run(db,id);await engine.fresh(db,r);
 if(r.stage!=='stories'||r.state!=='complete')throw Error('Select a completed story plan');
 if(r.revision!==input.revision)throw Error('STALE: story plan changed. Reload before reviewing.');
 if(input.action==='edit'){
  if((await db.query('SELECT 1 FROM pm_proposal.receipts WHERE run=$1 LIMIT 1',[id])).rows.length)throw Error('Published plans require explicit reconciliation before editing');
  const story=r.output.stories.find(s=>s.id===input.storyId);if(!story)throw Error('Unknown story');
  const output=structuredClone(r.output),target=output.stories.find(s=>s.id===story.id);
  target.title=input.title;target.outcome=input.outcome;
  if(target.title===story.title&&target.outcome===story.outcome)return r;
  const result=await engine.edit(db,id,r.revision,output);
  await db.query('INSERT INTO pm_workspace.events(project,actor,action,detail) VALUES($1,$2,$3,$4)',[r.project,actor,'Edited planning story',{runId:id,storyId:story.id,previousRevision:r.revision,revision:result.revision,approvalsCleared:true}]);
  return result;
 }
 if(input.action!=='approve'||!Array.isArray(input.storyIds)||!input.storyIds.length||new Set(input.storyIds).size!==input.storyIds.length)throw Error('Select unique stories to approve');
 const verified=require('./verified-plan.cjs'),{validation}=await verified.load(db,r.parent);verified.assertExecutable(validation);
 const selected=r.output.stories.filter(s=>input.storyIds.includes(s.id));if(selected.length!==input.storyIds.length)throw Error('Unknown story selection');
 const uncertainties=[...(r.output.uncertainty||[]),...selected.flatMap(s=>s.uncertainty||[])];
 if(uncertainties.some(u=>u.approvalRequired)&&input.acceptUncertainty!==true)throw Error('Explicit assumption approval required');
 const previous=r.approval?.planRevision===r.revision&&r.approval?.deliveryRevision===validation.revision?r.approval.items||{}:{};
 if(verified.approved(r,validation))return r;
 const pending=selected.filter(s=>previous[s.id]!==hash(s));if(!pending.length)return r;
 const p=await engine.project(db,r.project);
 const outlineRecords=p.content.planningAcceptanceTest?null:await record(db,{...r,reviewKey:hash(pending.map(s=>s.id).sort()),output:{...r.output,stories:pending}},actor,input.acceptUncertainty===true);
 const items={...previous,...Object.fromEntries(pending.map(s=>[s.id,hash(s)]))};
 const complete=r.output.stories.every(s=>items[s.id]===hash(s));
 const approval={deliveryRevision:validation.revision,validation:{version:validation.version,revision:validation.revision,findings:validation.findings},planRevision:r.revision,revision:complete?r.revision:null,items,actor,at:new Date().toISOString(),outlineRecords:outlineRecords||r.approval?.outlineRecords||null};
 if(complete)Object.assign(approval,await require('./revision-records.cjs').record(db,r));
 await db.query('UPDATE pm_proposal.runs SET approval=$2 WHERE id=$1',[id,approval]);
 await db.query('INSERT INTO pm_workspace.events(project,actor,action,detail) VALUES($1,$2,$3,$4)',[r.project,actor,'Approved selected planning stories',{runId:id,revision:r.revision,storyIds:pending.map(s=>s.id),complete}]);
 return engine.run(db,id);
}
module.exports={review};
