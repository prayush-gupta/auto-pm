'use strict';
const {hash}=require('../planning-modes.cjs');
const {stableId}=require('../bootstrap/publication.cjs');
const pipeline=require('./work-first.cjs');
function assertQualityConsent(output,acknowledged){
 if(output.qualityReview?.findings?.length&&!acknowledged)throw Object.assign(Error('Review the flagged plan findings and explicitly acknowledge them before approving this revision.'),{code:'PLAN_QUALITY_REVIEW_REQUIRED',status:409});
}
function validateCoverage(output){
 if(!output.obligationInventory)return;
 const inventory=new Map(output.obligationInventory.map(o=>[o.id,o])),covered=new Set(),sliceIds=new Set();
 if(inventory.size!==output.obligationInventory.length)throw Error('Duplicate approved obligation identity');
 for(const story of output.masterStories){
  const slices=new Map((story.deliverySlices||[]).map(d=>[d.id,d])),allocations=new Set();
  if(slices.size!==(story.deliverySlices||[]).length)throw Error('Duplicate delivery slice identity');
  for(const slice of slices.values()){
   if(sliceIds.has(slice.id)||!slice.obligationIds?.length||new Set(slice.obligationIds).size!==slice.obligationIds.length)throw Error('Duplicate or unallocated delivery slice');sliceIds.add(slice.id);
   for(const id of slice.obligationIds)if(!story.obligationCoverage?.some(c=>c.obligationId===id&&c.deliverySliceId===slice.id))throw Error('Delivery slice coverage disagrees with allocation');
  }
  for(const c of story.obligationCoverage||[]){const key=JSON.stringify([c.workId,c.obligationId,c.deliverySliceId]);if(allocations.has(key))throw Error('Duplicate obligation allocation');allocations.add(key);const obligation=inventory.get(c.obligationId),slice=slices.get(c.deliverySliceId);
   if(!obligation||obligation.workId!==c.workId||Boolean(obligation.foundation)!==Boolean(story.foundation)||!slice?.obligationIds.includes(c.obligationId)||story.workIds&&!story.workIds.includes(c.workId))throw Error('Invalid approved obligation or slice reference');covered.add(c.obligationId);
  }
 }
 if([...inventory.keys()].some(id=>!covered.has(id)))throw Error('Approved obligations remain unallocated');
}
function validate(output){
 validateCoverage(output);
 if(output.amendment?.unresolvedMappings?.length)throw Error('Review ambiguous published identities before approving this amendment');
 if(output.pipeline!==pipeline.VERSION||output.epics[0]?.kind!=='foundation'||output.epics[0]?.title!=='Foundation')throw Error('Foundation must be the first reporting Epic');
 const stories=output.masterStories,ids=new Set(stories.map(s=>s.id));
 if(!stories.length)throw Error('The master plan has no stories');
 pipeline.partition(stories,output.epics.filter(e=>e.storyIds.length),'storyIds');
 const epicById=new Map(output.epics.map(e=>[e.id,e]));
 if(epicById.size!==output.epics.length)throw Error('Duplicate reporting Epic');
 for(const s of stories){const epic=epicById.get(s.parentId);if(!epic||!epic.storyIds.includes(s.id)||Boolean(s.foundation)!==(epic.kind==='foundation'))throw Error('Story reporting category does not match its Foundation scope');}
 const links=stories.flatMap(s=>s.dependencies.map(producer=>({producer,consumer:s.id})));
 pipeline.topological(stories,links);
 const declared=output.dependencyLinks||[];
 if(declared.some(l=>!ids.has(l.producer)||!ids.has(l.consumer))||hash([...new Set(declared.map(l=>l.producer+':'+l.consumer))].sort())!==hash([...new Set(links.map(l=>l.producer+':'+l.consumer))].sort()))throw Error('Master story dependencies disagree with the execution flow');
 return output;
}
function projections(parent){
 validate(parent.output);
 return parent.output.epics.map(epic=>{
  const stories=parent.output.masterStories.filter(s=>s.parentId===epic.id);
  const output={pipeline:pipeline.VERSION,stories,uncertainty:[]};
  return {id:stableId(parent.id+':stories:'+epic.id+':'+parent.revision),project:parent.project,parent:parent.id,stage:'stories',state:'complete',snapshot:{...parent.snapshot,epic,parentRevision:parent.revision},output,revision:hash(output)};
 });
}
function validation(parent,plans){
 const output=validate(parent.output),nodes=plans.flatMap(plan=>plan.output.stories.map(s=>({...s,projectId:parent.project,kind:s.foundation?'foundation':'feature',...(s.foundation?{purpose:'initial'}:{}),executable:true,epicId:s.parentId,revision:hash(s),runId:plan.id,scope:s.outcome,order:s.executionOrder,completion:'integration'})));
 const shared=parent.snapshot?.sharedFoundation;
 if(shared)for(const node of nodes)if(node.kind==='feature')node.sharedFoundation=shared;
 const byId=new Map(nodes.map(n=>[n.id,n]));
 const edges=output.dependencyLinks.map(l=>({producer:l.producer,consumer:l.consumer,hard:true,type:'integration',evidence:{revision:byId.get(l.producer).revision,reference:l.producer,reason:l.reason||'Draft logical execution prerequisite'},origin:l.origin||'draft'}));
 return {version:1,pipeline:pipeline.VERSION,parentId:parent.id,parentRevision:parent.revision,plans:plans.map(p=>({id:p.id,revision:p.revision})),nodes,edges,mappings:[],requirements:[],findings:[],groomingQuestions:output.groomingQuestions||[],executable:true,readiness:'draft_for_grooming',revision:hash([parent.revision,plans.map(p=>[p.id,p.revision]),edges,...(shared?[shared]:[])])};
}
async function approve(db,initial,revision,actor,acknowledgeQualityFindings=false){
 const engine=require('./engine.cjs');
 if(!actor||actor==='local operator')throw Error('Sign in to approve the complete plan');
 await db.query('SELECT id FROM pm_proposal.runs WHERE id=$1 FOR UPDATE',[initial.id]);
 const parent=await engine.run(db,initial.id);await engine.fresh(db,parent);
 if(parent.state!=='complete'||parent.revision!==revision)throw Error('STALE: review the current complete master plan');
 validate(parent.output);
 if(parent.approval?.revision===revision)return parent;
 assertQualityConsent(parent.output,acknowledgeQualityFindings);
 const plans=projections(parent),graph=validation(parent,plans);
 // One owner decision approves the master plan. Per-Epic records are read/write
 // projections for tracker publication, never independently generated plans.
 for(const plan of plans){
  const approval={revision:plan.revision,planRevision:plan.revision,masterPlanRevision:revision,deliveryRevision:graph.revision,actor,at:new Date().toISOString(),questionsDeferredToGrooming:true};
  await db.query("INSERT INTO pm_proposal.runs(id,project,parent,stage,snapshot,state,output,revision,approval,progress) VALUES($1,$2,$3,'stories',$4,'complete',$5,$6,$7,$8) ON CONFLICT(id) DO NOTHING",[plan.id,plan.project,plan.parent,plan.snapshot,plan.output,plan.revision,approval,{stage:'Approved as part of the complete plan'}]);
  Object.assign(approval,await require('./revision-records.cjs').record(db,plan));
  await db.query('UPDATE pm_proposal.runs SET approval=$2 WHERE id=$1',[plan.id,approval]);
 }
 const approval={revision,...await require('./revision-records.cjs').record(db,parent),actor,at:new Date().toISOString(),scope:'whole-plan',...(parent.output.qualityReview?.findings?.length?{qualityFindingsAcknowledged:{revision,actor,findingsHash:hash(parent.output.qualityReview.findings)}}:{}),deliveryRevision:graph.revision,questionsDeferredToGrooming:true};
 await db.query('UPDATE pm_proposal.runs SET approval=$2 WHERE id=$1',[parent.id,approval]);
 await db.query('INSERT INTO pm_workspace.events(project,actor,action,detail) VALUES($1,$2,$3,$4)',[parent.project,actor,'Approved complete development plan',{runId:parent.id,revision,stories:parent.output.masterStories.length,epics:parent.output.epics.length,questionsDeferredToGrooming:true}]);
 return engine.run(db,parent.id);
}
async function requestChanges(db,id,input,actor){
 const engine=require('./engine.cjs'),reason=String(input.reason||'').trim();
 if(!actor||!reason||reason.length>2000)throw Error('Describe the requested plan changes in 1–2000 characters');
 await db.query('SELECT id FROM pm_proposal.runs WHERE id=$1 FOR UPDATE',[id]);
 const parent=await engine.run(db,id);await engine.fresh(db,parent);
 if(parent.output?.pipeline!==pipeline.VERSION||!parent.output.masterStories||parent.state!=='complete'||parent.revision!==input.revision)throw Error('STALE: review the current complete master plan');
 const published=(await db.query('SELECT 1 FROM pm_proposal.receipts WHERE local_id=ANY($1::uuid[]) LIMIT 1',[parent.output.masterStories.map(s=>s.id)])).rowCount>0;
 const snapshot={...parent.snapshot,...(published?{amendmentBase:{id:parent.id,revision:parent.revision,output:parent.output}}:{}),reviewFeedback:{reason,actor,revision:parent.revision,at:new Date().toISOString()}};
 if(parent.approval?.revision===parent.revision)snapshot.reviewBaseline=parent.output;
 await db.query("UPDATE pm_proposal.runs SET snapshot=$2,state='queued',approval=NULL,progress=$3 WHERE id=$1",[id,snapshot,{stage:'Plan changes requested'}]);
 await db.query('INSERT INTO pm_workspace.events(project,actor,action,detail) VALUES($1,$2,$3,$4)',[parent.project,actor,'Requested complete plan changes',{runId:id,revision:parent.revision,reason}]);
 return {id,state:'queued'};
}
module.exports={assertQualityConsent,validateCoverage,validate,projections,validation,approve,requestChanges};
