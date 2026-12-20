const engine=require('./engine.cjs');
async function receipts(db,run){
 const epicId=run.epic_id||run.snapshot?.epic?.id;
 const ids=[epicId,...(run.output?.stories||[]).map(s=>s.id)].filter(Boolean);
 if(!ids.length)return [];
 return (await db.query('SELECT local_id,tracker_id,state,detail FROM pm_proposal.receipts WHERE local_id=ANY($1::uuid[])',[ids])).rows;
}
async function status(db,id){
 const parent=await engine.run(db,id);if(parent.stage!=='consolidation')throw Error('Select consolidated Epics');
 let validation=null;try{validation=(await require('./verified-plan.cjs').load(db,id)).validation;}catch{}
 const rows=(await db.query("SELECT id,revision,output,approval,snapshot->'epic'->>'id' AS epic_id FROM pm_proposal.runs WHERE parent=$1 AND stage='stories' AND state='complete' AND snapshot->>'parentRevision'=$2 ORDER BY created_at DESC,id DESC",[id,parent.revision])).rows;
 const plans=[];for(const epic of parent.output.epics){const run=rows.find(r=>r.epic_id===epic.id);if(run)plans.push({id:run.id,revision:run.revision,epic_id:epic.id,publicationVerified:!!validation?.executable&&require('./verified-plan.cjs').approved(run,validation)&&run.approval?.publication?.deliveryRevision===validation.revision,receipts:await receipts(db,run)});}
 const p=await engine.project(db,parent.project);
 const resources=[...new Set([...(parent.output.epics||[]).map(e=>e.id),...rows.flatMap(r=>(r.output.stories||[]).map(s=>s.id))])];
 const unresolved=(await db.query("SELECT resource_id,run_id,state,detail FROM pm_proposal.write_intents WHERE (resource_id=ANY($1::uuid[]) OR run_id=ANY($2::uuid[])) AND state<>'resolved'",[resources,[parent.id,...rows.map(r=>r.id)]])).rows;
 return {validation,projectId:Number(p.content.openProject?.id||p.content.settings?.openProjectId)||null,plans,unresolved,complete:plans.length===parent.output.epics.length&&plans.every(p=>p.publicationVerified)&&!unresolved.length};
}
module.exports={receipts,status};
