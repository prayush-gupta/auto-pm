'use strict';
// A revision-bound projection of existing proposal records into the Foundation
// graph contract. This is validation output, never a second editable graph.
const f=require('../foundation-execution.cjs');
const normalize=v=>String(v||'').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu,' ').trim();
const foundation=e=>e.kind==='foundation'||[e,...(e.memberEpics||[])].some(m=>(m.storyGuidance||'').includes('Auto-PM Foundation Epic.'));
function validate(parent,plans,{requirements=[]}={}){
 const findings=[],mappings=[],nodes=[],edges=[];
 const add=(code,ids,question,action)=>findings.push({code,ids,question,action,blocking:true});
 for(const epic of parent.output.epics){
  const run=plans.find(r=>r.snapshot.epic?.id===epic.id);
  if(!run||run.state!=='complete'||!run.output?.stories?.length){add('missing-plan',[epic.id],'Story decomposition is incomplete for '+epic.title,'Complete this Epic’s current story plan.');continue;}
  const kind=foundation(epic)?'foundation':'feature';
  for(const s of run.output.stories||[])nodes.push({...s,projectId:parent.project,kind,...(kind==='foundation'?{purpose:'initial'}:{}),executable:true,epicId:epic.id,initiativeIds:epic.initiativeIds||epic.memberIds||[],revision:f.hash(s),runId:run.id,order:nodes.length,scope:s.outcome,requirementIds:s.requirementIds||[],completion:'integration'});
  for(const u of [...(epic.uncertainty||[]),...(run.output.uncertainty||[])])if(u.approvalRequired)add('question',[epic.id],u.issue,'Resolve the question in the source plan and regenerate or edit the affected plan.');
 }
 for(const node of nodes){const epic=parent.output.epics.find(e=>e.id===node.epicId),allowed=[epic,...(epic?.memberEpics||[])].flatMap(e=>e?.deliveryItems||[]).map(i=>i.id);for(const id of node.planningItemIds||[])if(allowed.length&&!allowed.includes(id))add('planning-item-identity',[node.id],`Outcome ${id} does not belong to this Epic`,'Select an exact original development item owned by this Epic.');}
 const byId=new Map(nodes.map(n=>[n.id,n]));
 if(byId.size!==nodes.length)add('duplicate-id',[],'Multiple stories share an identity','Preserve distinct stable identities.');
 for(const n of nodes){
  for(const u of n.uncertainty||[])if(u.approvalRequired)add('question',[n.id],u.issue,'Record the decision and update this story before executable approval.');
  for(const ref of n.dependencies||[]){
   const candidates=byId.has(ref)?[byId.get(ref)]:nodes.filter(s=>normalize(s.title)===normalize(ref));
   mappings.push({consumer:n.id,reference:ref,candidates:candidates.map(s=>s.id),resolvedId:candidates.length===1?candidates[0].id:null});
   if(candidates.length!==1){add(candidates.length?'ambiguous-dependency':'missing-dependency',[n.id],`Which prerequisite does “${ref}” identify?`,'Select an exact story ID, or replace this reference with an explicitly typed document/contract prerequisite.');continue;}
   const producer=candidates[0];
   edges.push({producer:producer.id,consumer:n.id,hard:true,type:'integration',evidence:{revision:producer.revision,reference:producer.id,reason:'Implementation prerequisite in approved story scope'}});
  }
 }
 for(const n of [...nodes])for(const prerequisite of n.prerequisites||[]){
  const edge={...prerequisite,consumer:n.id,hard:true};
  if(['artifact','contract','policy'].includes(edge.type)){
   const source=(parent.snapshot?.sources||[]).find(s=>'source:'+s.id===edge.producer);
   if(!source||source.revision!==edge.evidence?.revision){add('document-prerequisite',[n.id],`Document/contract evidence for ${edge.producer} is missing or stale`,'Select an approved source and its exact content revision.');continue;}
   if(!byId.has(edge.producer)){const artifact={id:edge.producer,projectId:parent.project,kind:'foundation',purpose:'initial',title:source.title,executable:false,revision:source.revision,artifactPredicate:{approved:true,revision:source.revision},references:[],requirementIds:[],scope:source.title};nodes.push(artifact);byId.set(artifact.id,artifact);}
  }else if(!byId.has(edge.producer)||byId.get(edge.producer).revision!==edge.evidence?.revision){add('typed-prerequisite',[n.id],`Prerequisite ${edge.producer} is missing or stale`,'Select a current stable story ID and its exact revision.');continue;}
  edges.push(edge);
 }
 // Preserve the Bootstrap dependency contract through decomposition. The model
 // declares which original task each story implements; no component/title guess.
 const items=[...new Map(parent.output.epics.flatMap(e=>[e,...(e.memberEpics||[])].flatMap(m=>m.deliveryItems||[])).map(i=>[i.id,i])).values()];
 for(const item of items){
  const consumers=nodes.filter(n=>n.planningItemIds?.includes(item.id));
  if(!consumers.length)add('decomposition-coverage',[],`Development outcome ${item.id}: ${item.title} has no story`,'Assign its exact planningItemIds to the stories implementing this outcome.');
  for(const dep of item.dependsOn||[]){
   const producers=nodes.filter(n=>n.planningItemIds?.includes(dep));
   if(!producers.length)add('decomposition-dependency',consumers.map(n=>n.id),`Development prerequisite ${dep} has no story`,'Preserve this prerequisite by decomposing its original development outcome.');
   for(const to of consumers)for(const from of producers)if(from.id!==to.id)edges.push({producer:from.id,consumer:to.id,hard:true,type:'integration',evidence:{revision:from.revision,reference:from.id,reason:'Inherited development-plan prerequisite '+dep}});
  }
 }
 // Inherit declared Epic prerequisites, including Bootstrap task IDs retained in
 // memberEpics. Never infer component or requirement IDs as story dependencies.
 const epics=parent.output.epics;
 for(const epic of epics){
  const deps=[...new Set([epic,...(epic.memberEpics||[])].flatMap(e=>e.prerequisiteEpicIds||[]))];
  for(const dep of deps){if(items.length)continue;const target=epics.find(e=>e.id===dep||e.memberIds?.includes(dep));if(!target){add('missing-epic-dependency',[epic.id],`Missing prerequisite Epic ${dep}`,'Restore its identity or explicitly revise the prerequisite.');continue;}
   for(const to of nodes.filter(n=>n.epicId===epic.id))for(const from of nodes.filter(n=>n.epicId===target.id))edges.push({producer:from.id,consumer:to.id,hard:true,type:'integration',evidence:{revision:from.revision,reference:from.id,reason:'Inherited Epic prerequisite'}});
  }
 }
 // Similar scope is a review finding, never authority to merge or delete.
 for(let i=0;i<nodes.length;i++)for(let j=i+1;j<nodes.length;j++){
  const a=nodes[i],b=nodes[j];if(!a.executable||!b.executable)continue;const words=v=>new Set(normalize(v).split(' ').filter(w=>w.length>3)),aa=words(a.outcome),bb=words(b.outcome),intersection=[...aa].filter(w=>bb.has(w)).length;
  if(normalize(a.title)===normalize(b.title)||normalize(a.outcome)&&normalize(a.outcome)===normalize(b.outcome)||(Math.min(aa.size,bb.size)>=6&&intersection/Math.max(aa.size,bb.size)>=.7))add('scope-overlap',[a.id,b.id],`Do “${a.title}” and “${b.title}” deliver distinct outcomes?`,'Specify distinct scope and acceptance criteria for both stories; preserve published IDs.');
 }
 requirements=[...new Map([...epics.flatMap(e=>[e,...(e.memberEpics||[])].flatMap(m=>(m.requirementIds||[]).map(id=>({id,mandatory:true})))),...requirements].map(r=>[r.id,r])).values()];
 for(const req of requirements.filter(r=>r.mandatory!==false&&!['present_verified','not_applicable'].includes(r.discovery)))if(!nodes.some(n=>n.requirementIds.includes(req.id)))add('coverage',[],`Requirement ${req.id}: ${req.text||req.title||'coverage is missing'}`,'Assign this requirement ID to a story with acceptance criteria.');
 for(const n of nodes.filter(n=>n.executable))if(!n.acceptanceCriteria?.length&&!n.criteria?.length)add('acceptance',[n.id],`What proves “${n.title}” is complete?`,'Define testable acceptance criteria before executable approval.');
 const uniqueEdges=[...new Map(edges.map(e=>[[e.producer,e.consumer,e.type].join(':'),e])).values()];
 try{f.graph(parent.project,nodes,uniqueEdges);}catch(error){add('graph',[],error.message,'Resolve self references, cycles, ownership, and inherited prerequisites in the current story plans.');}
 const result={version:1,parentId:parent.id,parentRevision:parent.revision,plans:plans.map(r=>({id:r.id,revision:r.revision})),requirements,nodes,edges:uniqueEdges,mappings,findings,executable:!findings.length};
 return {...result,revision:f.hash(result)};
}
async function load(db,parentId){
 const engine=require('./engine.cjs'),parent=await engine.run(db,parentId);await engine.fresh(db,parent);
 const latest=(await db.query("SELECT id FROM pm_proposal.runs WHERE project=$1 AND stage='consolidation' AND NOT(snapshot ? 'foundationReset') ORDER BY created_at DESC,id DESC LIMIT 1",[parent.project])).rows[0];
 if(latest&&latest.id!==parent.id)throw Error('STALE: a newer consolidated project plan exists');
 if(parent.stage!=='consolidation'||parent.approval?.revision!==parent.revision)throw Error('Approve the current consolidated Epics first');
 const rows=(await db.query("SELECT * FROM pm_proposal.runs WHERE parent=$1 AND stage='stories' AND snapshot->>'parentRevision'=$2 ORDER BY created_at DESC,id DESC",[parent.id,parent.revision])).rows;
 const plans=parent.output.epics.map(e=>rows.find(r=>r.snapshot.epic?.id===e.id)).filter(Boolean);
 for(const r of plans)await engine.fresh(db,r);
 if(plans.some(r=>r.snapshot.parentRevision!==parent.revision))throw Error('STALE: story plans belong to another Epic revision');
 const substitutions=await require('../story-substitutions.cjs').records(db,parent.project),current=validation=>require('../story-substitutions.cjs').projectGraph(validation,substitutions);
 if(parent.output.pipeline==='work-first-v1')return {parent,plans,validation:current(require('./plan-review.cjs').validation(parent,plans))};
 const state=require('../bootstrap/state.cjs');
 const artifacts=await Promise.all(['requirements','stack-manifest'].map(key=>state.approved(db,parent.project,key)));
 const registry=(await db.query('SELECT requirement_key AS id,current_text AS text FROM pm_planning.requirement_registry WHERE project_id=$1 AND present ORDER BY requirement_key',[parent.project])).rows;
 const requirements=[...new Map([...registry,...artifacts.filter(Boolean).flatMap(a=>a.content.requirements||a.content.foundationRequirements||[])].map(r=>[r.id,r])).values()];
 return {parent,plans,validation:current(validate(parent,plans,{requirements}))};
}
function assertExecutable(v){if(!v.executable)throw Error('Delivery plan blocked: '+v.findings.slice(0,5).map(f=>f.question+' '+f.action).join('; '));return v;}
function approved(run,v){return run.approval?.revision===run.revision&&run.approval?.deliveryRevision===v.revision;}
module.exports={validate,load,assertExecutable,approved,foundation,normalize};
