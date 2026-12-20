const {collection}=require('./grooming-dependencies.cjs');
const linkId=(row,key)=>String(row._links?.[key]?.href?.split('/').pop()||'');

// Stable topological order: preserve the approved requirement/story order for ties.
function orderStories(stories){
 const byId=new Map(stories.map(s=>[s.id,s])),remaining=new Set(byId.keys()),ordered=[];
 while(remaining.size){
  const available=[...remaining].filter(id=>byId.get(id).dependencies.every(dep=>!remaining.has(dep)));
  if(!available.length)break;
  for(const id of available){const story=byId.get(id);story.level=Math.max(0,...story.dependencies.map(dep=>(byId.get(dep)?.level??-1)+1));ordered.push(story);remaining.delete(id);}
 }
 for(const id of remaining){const story=byId.get(id);story.blockers.push('Dependency cycle or a prerequisite affected by a cycle');story.level=0;ordered.push(story);}
 for(const story of ordered){
  for(const dep of story.dependencies)if(!byId.has(dep))story.blockers.push('Unresolved prerequisite '+dep);else if(!byId.get(dep).complete)story.blockers.push('Waiting for #'+dep+' '+byId.get(dep).title+'. Complete its approved implementation, QA and integration evidence.');
  const sharedWaiting=story.sharedFoundation&&story.sharedFoundation.status!=='ready';
  story.dependencyState=sharedWaiting||story.dependencies.some(dep=>!byId.get(dep)?.complete)?'waiting':'ready';
  story.state=story.complete?'completed':story.job?'in_progress':story.blockers.length?'blocked':'ready';
 }
 return ordered;
}

// A read-only projection of retained history. Never use this to authorize
// implementation, qualify a PR head or verify a merge.
function decisionTrace(content,id,plan,integration,merge){
 const approvals=content.approvals||{};
 const decisions=Object.values(approvals).filter(a=>String(a.wp)===String(id)&&a.status==='approved');
 const attempts=Object.values(content.jobs||{}).filter(j=>String(approvals[j.gate1]?.wp)===String(id));
 const completed=e=>Boolean(e?.stage_one_report_id&&e.blind_report_id&&e.test_output_id);
 return {plan:plan?.runId||plan?.id,implementation:decisions.some(a=>a.gate==='gate1'),
  prs:[...new Set(attempts.map(j=>j.integration?.qa?.prId||j.integration?.receipt?.prId||j.pr_number||j.pr?.number).filter(Boolean))],
  active:attempts.some(j=>['running','submitted','in_progress'].includes(j.state)),
  qa:decisions.some(a=>a.gate==='gate2'&&completed(a.evidence))||attempts.some(j=>completed(j.integration?.qa?.evidence))||!!integration?.qa,
  merged:!!merge?.sha};
}

async function load(db,p,tracker=require('./planning-v2/publication.cjs').client({featureId:p.id}),adapters={}){
 const sharedStatuses=new Map();
 const parent=p.parent_project_id?await require('./feature-tracker-scope.cjs').parentBinding(db,p.id):null;
 if(p.parent_project_id&&parent?.projectId!==p.parent_project_id)throw Error('Feature tracker binding changed. Refresh the delivery queue.');
 const content=p.content,project=parent?.trackerProjectId??Number(require('./execution.cjs').openProjectId(p));
 const scope=require('./feature-tracker-scope.cjs'),binding=parent;
 if(binding&&p.content.openProject?.id&&Number(p.content.openProject.id)!==project)throw Error('The OpenProject destination changed. Refresh the delivery queue.');
 const members=binding?new Set(await scope.ownedIds(db,p.id)):null;
 if(members&&!members.size)return {runnerJobs:[],stories:[],edges:[],generatedAt:new Date().toISOString()};
 const filters=encodeURIComponent(JSON.stringify([{status:{operator:'*',values:[]}}]));
 const [rows,statuses]=await Promise.all([
  collection(tracker,'/api/v3/projects/'+project+'/work_packages?pageSize=100&filters='+filters),
  collection(tracker,'/api/v3/statuses')
 ]);
 const inventory=members?rows.filter(row=>members.has(Number(row.id))&&linkId(row,'project')===String(project)):rows;
 const bindings=content.bootstrap?.workPackages||{},owned=new Map();
 const receipts=(await db.query("SELECT t.*,(r.snapshot ? 'foundationReset') AS planning_reset FROM pm_proposal.receipts t JOIN pm_proposal.runs r ON r.id=t.run WHERE r.project=$1",[p.id])).rows;
 const retired=new Set(receipts.filter(r=>r.planning_reset).map(r=>String(r.tracker_id)));
 for(const receipt of receipts)if(receipt.tracker_id&&!receipt.planning_reset)owned.set(String(receipt.tracker_id),receipt.local_id);
 for(const [id,b] of Object.entries(bindings))if(!b.isEpic&&!b.invalidatedAt)owned.set(String(id),b.localId);
 for(const [key,item] of Object.entries(content.items||{}))if((!item.type||String(item.type).toLowerCase()==='user story'||Number(item.type)===Number(content.openProject?.types?.story))&&!bindings[String(item.id)]?.isEpic&&!bindings[String(item.id)]?.invalidatedAt&&(!retired.has(String(item.id))||owned.has(String(item.id))))owned.set(String(item.id),owned.get(String(item.id))||key);
 const verified=require('./planning-v2/verified-plan.cjs');
 let validation,plans=[],planError=null;
 if(content.foundationExecution){
  const state=content.foundationExecution;
  try{require('./foundation-execution.cjs').graph(p.id,state.nodes,state.edges);}catch(error){planError=error.message;}
  validation={nodes:state.nodes,edges:state.edges.filter(e=>e.hard),revision:state.graphRevision,executable:!planError};
 }else{
  const incremental=await require('./story-split-authority.cjs').delivery(db,p.id);
  if(incremental){validation=incremental.validation;plans=incremental.plans;}else try{
   const parent=(await db.query("SELECT id FROM pm_proposal.runs WHERE project=$1 AND stage='consolidation' AND NOT(snapshot ? 'foundationReset') ORDER BY created_at DESC,id DESC LIMIT 1",[p.id])).rows[0];
   if(!parent)throw Error('Create and approve a project delivery plan.');
   ({validation,plans}=await verified.load(db,parent.id));
   if(!validation.executable)planError=validation.findings.map(f=>f.question+' '+f.action).join('; ');
  }catch(error){planError=error.message;}
 }
 const substitutions=await require('./story-substitutions.cjs').records(db,p.id);
 if(validation)validation=require('./story-substitutions.cjs').projectGraph(validation,substitutions);
 const planned=validation?.nodes||[],aliases=new Map([...owned].flatMap(([id,key])=>[[id,id],[String(key),id]]));
 for(const n of planned)if(n.receipt?.trackerId){aliases.set(n.id,String(n.receipt.trackerId));if(n.splitOperation)owned.set(String(n.receipt.trackerId),n.id);}
 const planById=new Map(planned.map((s,i)=>[s.id,{...s,order:i,dependencies:(validation.edges||[]).filter(e=>e.consumer===s.id).map(e=>e.producer)}]));
 const closed=new Set(statuses.filter(s=>s.isClosed).map(s=>String(s.id))),jobs=Object.values(content.jobs||{}),approvals=content.approvals||{};
 const stories=[];
 for(const row of inventory){
  const id=String(row.id);if(!owned.has(id)||linkId(row,'project')!==String(project)||bindings[id]?.isEpic||row._links?.type?.title?.toLowerCase()==='epic')continue;
  const plan=planById.get(owned.get(id))||[...planById.values()].find(n=>String(n.receipt?.trackerId)===id),relations=await collection(tracker,'/api/v3/work_packages/'+id+'/relations');
  const satisfiedArtifacts=new Set((validation?.edges||[]).filter(e=>e.consumer===plan?.id&&['artifact','contract','policy'].includes(e.type)&&planned.some(n=>n.id===e.producer&&n.artifactPredicate?.approved===true&&n.artifactPredicate.revision===e.evidence.revision)).map(e=>aliases.get(e.producer)||e.producer));
  const dependencies=new Set((plan?.splitOperation?(validation.edges||[]).filter(e=>e.consumer===plan.id).map(e=>e.producer):plan?.dependencies||[]).map(dep=>aliases.get(String(dep))||String(dep)));
  for(const r of relations){const from=linkId(r,'from'),to=linkId(r,'to');if((r.type==='requires'||r.type==='follows')&&from===id)dependencies.add(to);if((r.type==='required'||r.type==='precedes'||r.type==='blocks')&&to===id)dependencies.add(from);if(r.type==='blocked'&&from===id)dependencies.add(to);}
  for(const dep of satisfiedArtifacts)dependencies.delete(dep);
  const designReadiness=require('./ux-delivery/readiness.cjs').project(p,id);
  const blockers=designReadiness.coding.blockers.map(b=>b.reason);
  try{await require('./story-substitutions.cjs').admission(db,p.id,Number(id));}catch(error){blockers.push(error.message);}
  if(planError)blockers.push('Resolve delivery planning: '+planError);
  const receipt=receipts.find(r=>r.local_id===plan?.id);
  if(receipt?.baseline&&['subject','description','parent','project','type'].some(k=>require('./foundation-execution.cjs').hash(require('./planning-v2/publication.cjs').baseline(row)[k])!==require('./foundation-execution.cjs').hash(receipt.baseline[k])))blockers.push('Published scope changed in OpenProject; preserve the edit and explicitly reconcile and approve its scope.');
  if(!plan)blockers.push('Map this published story to the current verified delivery plan before implementation.');
  const run=plans.find(r=>r.id===plan?.runId);
  const approvalReady=plan?.splitApproved||plan?.incrementalApproved|| (content.foundationExecution?content.foundationExecution.approvals?.[plan?.id]?.revision===plan?.revision:!!run&&verified.approved(run,validation));
  const publicationReady=plan?.splitApproved||plan?.incrementalPublished|| (content.foundationExecution?plan?.receipt?.verified===true:!!run&&run.approval?.publication?.deliveryRevision===validation?.revision);
  if(!approvalReady)blockers.push('Approve the exact current project delivery plan.');
  if(!publicationReady)blockers.push('Resume publication and verify all native prerequisite relations.');
  for(const dep of (plan?.dependencies||[]).filter(dep=>!satisfiedArtifacts.has(aliases.get(dep)||dep))){const target=aliases.get(dep);if(target&&!require('./planning-v2/prerequisite-relations.cjs').pairs(relations).some(e=>String(e.from)===target&&String(e.to)===id))blockers.push('Restore prerequisite relation from #'+target+' by resuming verified publication.');}

  const shared=bindings[id]?.sharedFoundation;
  let sharedFoundation;
  if(shared){
   const key=JSON.stringify(shared);
   if(!sharedStatuses.has(key))sharedStatuses.set(key,await require('./shared-foundation.cjs').status(db,p,shared,{...adapters,tracker}));
   sharedFoundation=sharedStatuses.get(key);
   if(sharedFoundation.status!=='ready')blockers.push(sharedFoundation.reason);
  }
  const localSetup=content.bootstrap?.approvedArtifacts?.['development-plan']?.content.foundation.length>0;
  if((!shared||localSetup||content.foundationExecution)&&(content.bootstrap?.runId||content.foundationExecution||planned.some(n=>n.kind==='foundation'&&n.executable))&&(plan?.kind||bindings[id]?.kind)!=='foundation'&&!content.bootstrap?.ready&&!['Ready'].includes(content.foundationExecution?.state))blockers.push('Complete Foundation implementation, integrate its changes, and pass the required Foundation validation suite before starting feature work.');
  for(const dep of satisfiedArtifacts)dependencies.delete(dep);
  for(const question of require('./grooming-tasks.cjs').questions(row.description?.raw||''))blockers.push('Resolve story question: '+(question.text||question.question||String(question))+'. Record the answer in story grooming.');
  // Foundation admission verifies its milestone evidence; arbitrary closed tracker stories cannot satisfy implementation prerequisites.
  for(const dep of [...dependencies])if(!owned.has(dep)&&dep===String(content.bootstrap?.milestoneId)&&content.bootstrap?.ready&&closed.has(linkId(inventory.find(r=>String(r.id)===dep)||{},'status')))dependencies.delete(dep);
  const job=jobs.find(j=>String(approvals[j.gate1]?.wp)===id&&!['cancelled','failed','dispatch_failed','succeeded','completed'].includes(j.state));
  const integration=content.foundationExecution?.nodes?.find(n=>String(n.receipt?.trackerId)===id)?.integration;
  const merge=Object.values(content.merges||{}).find(m=>String(m.wp)===id)|| (String(content.merge?.wp)===id?content.merge:null);
  const gate=merge&&content.approvals?.[merge.gate];
  const integrated=integration?.accepted&&integration.qa&&integration.approval||merge&&gate?.status==='approved'&&gate.head_sha===merge.sha&&gate.evidence?.stage_one_report_id&&gate.evidence?.blind_report_id&&gate.evidence?.test_output_id;
  const sources=run?.snapshot?.sources||[],sections=run?.snapshot?.sections||[];
  const requirements=(plan?.references||[]).map(ref=>{const section=sections.find(s=>s.sectionId===ref.sectionId),source=sources.find(s=>s.id===section?.sourceId);return {title:source?.title||'Approved source documentation',url:source?require('./public-origins.cjs').resource('outline','/doc/'+source.id):null};});
  if(closed.has(linkId(row,'status'))&&!integrated)blockers.push('Tracker status is closed; record the approved merge and required QA/integration evidence to complete this prerequisite.');
  let groomingFailure=null;const trackerStatus=row._links?.status?.title||statuses.find(s=>String(s.id)===linkId(row,'status'))?.name||null;
  if(['Failed','Needs Clarification'].includes(trackerStatus)){try{groomingFailure=require('./grooming-failure.cjs').latest(await collection(tracker,'/api/v3/work_packages/'+id+'/activities'));}catch{groomingFailure={unavailable:true,reason:'The grooming failure details could not be loaded. Refresh or inspect the story activity in OpenProject.'};}}
  const trace=decisionTrace(content,id,plan,integration,merge);
  stories.push({trace,...(sharedFoundation?{sharedFoundation}:{}),designReadiness,primaryWorkstream:p.content.uxDelivery?.stories?.[id]?.primaryWorkstream,groomingFailure,approvalState:approvalReady?'approved':'needs_review',publicationState:publicationReady?'verified':'incomplete',dependencyState:dependencies.size?'waiting':'ready',id,title:row.subject,trackerStatus:row._links?.status?.title||statuses.find(s=>String(s.id)===linkId(row,'status'))?.name||null,revision:String(row.lockVersion),dependencies:[...dependencies],blockers,complete:!!integrated,job:job?.job_id||null,order:plan?.order??Number.MAX_SAFE_INTEGER,requirements});
 }
 stories.sort((a,b)=>a.order-b.order||Number(a.id)-Number(b.id));
 return {runnerJobs:await require('./runner-recovery.cjs').list(p,require('./runtime.cjs').current()),stories:orderStories(stories),edges:stories.flatMap(s=>s.dependencies.map(from=>({from,to:s.id}))),generatedAt:new Date().toISOString()};
}
module.exports={load,orderStories,decisionTrace};
