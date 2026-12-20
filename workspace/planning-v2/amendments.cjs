'use strict';
const {hash}=require('../planning-modes.cjs');
const membership=s=>hash([Boolean(s.foundation),[...(s.planningItemIds||[])].sort(),[...(s.initiativeIds||[])].sort()]);
function retain(base,output,decisions={}){
 const before=base.output,storyMap=new Map(),epicMap=new Map(),unresolved=[];
 const old=before.masterStories||[],next=output.masterStories||[];
 for(const story of next){
  const matches=old.filter(s=>s.id===story.id);
  if(matches.length===1){storyMap.set(story.id,matches[0].id);continue;}
  const candidates=old.filter(s=>membership(s)===membership(story));
  if(candidates.length===1&&next.filter(s=>membership(s)===membership(story)).length===1)storyMap.set(story.id,candidates[0].id);
  else if(candidates.length){
   const choice=decisions['story:'+story.id];
   if(choice&&choice!=='new'&&!candidates.some(s=>s.id===choice))throw Error('Invalid amendment story identity');
   if(choice&&choice!=='new')storyMap.set(story.id,choice);
   if(!choice)unresolved.push({kind:'story',id:story.id,title:story.title,candidates:candidates.map(s=>({id:s.id,title:s.title,outcome:s.outcome}))});
  }
 }
 if(new Set(next.map(s=>storyMap.get(s.id)||s.id)).size!==next.length)throw Error('Two amendment stories cannot share a published identity');
 const remap=id=>storyMap.get(id)||id;
 for(const epic of output.epics){
  const members=epic.storyIds.map(remap).sort();
  const exact=before.epics.find(e=>e.id===epic.id&&e.kind===epic.kind);
  if(exact){epicMap.set(epic.id,exact.id);continue;}
  const candidates=before.epics.filter(e=>e.kind===epic.kind&&(e.kind==='foundation'||hash([...e.storyIds].sort())===hash(members)));
  if(candidates.length===1)epicMap.set(epic.id,candidates[0].id);
  else {
   const overlaps=before.epics.filter(e=>e.kind===epic.kind&&e.storyIds.some(id=>members.includes(id)));
   const choice=decisions['epic:'+epic.id];
   if(choice&&choice!=='new'&&!overlaps.some(e=>e.id===choice))throw Error('Invalid amendment Epic identity');
   if(choice&&choice!=='new')epicMap.set(epic.id,choice);
   if(overlaps.length&&!choice)unresolved.push({kind:'epic',id:epic.id,title:epic.title,candidates:overlaps.map(e=>({id:e.id,title:e.title,outcome:e.purpose}))});
  }
 }
 if(new Set(output.epics.map(e=>epicMap.get(e.id)||e.id)).size!==output.epics.length)throw Error('Two amendment Epics cannot share a published identity');
 const revised={...output,masterStories:next.map(s=>({...s,id:remap(s.id),parentId:epicMap.get(s.parentId)||s.parentId,dependencies:s.dependencies.map(remap)})),
  epics:output.epics.map(e=>({...e,id:epicMap.get(e.id)||e.id,storyIds:e.storyIds.map(remap)})),
  dependencyLinks:output.dependencyLinks.map(l=>({...l,producer:remap(l.producer),consumer:remap(l.consumer)}))};
 const prior=new Map(old.map(s=>[s.id,s])),current=new Set(revised.masterStories.map(s=>s.id));
 revised.amendment={baseRunId:base.id,baseRevision:base.revision,unresolvedMappings:unresolved,identityDecisions:decisions,
  changed:revised.masterStories.filter(s=>prior.has(s.id)&&hash(s)!==hash(prior.get(s.id))).map(s=>({id:s.id,before:prior.get(s.id),after:s})),
  added:revised.masterStories.filter(s=>!prior.has(s.id)).map(s=>s.id),
  retainedOutsideCurrentScope:old.filter(s=>!current.has(s.id)).map(s=>({id:s.id,title:s.title,parentId:s.parentId,disposition:'retain_previous_published_identity'}))};
 return revised;
}
async function resolve(db,id,input,actor){
 if(!actor||actor==='local operator'||!String(input.reason||'').trim())throw Error('Signed-in reviewer and identity-review reason required');
 const engine=require('./engine.cjs'),initial=await engine.run(db,id);
 await db.query('SELECT pg_advisory_xact_lock(hashtext($1))',['publish-project:'+initial.project]);
 await db.query('SELECT id FROM pm_proposal.runs WHERE id=$1 FOR UPDATE',[id]);
 const run=await engine.run(db,id);await engine.fresh(db,run);
 if(run.state!=='complete'||run.revision!==input.revision||run.approval||!run.snapshot.amendmentBase)throw Error('Review the current unapproved amendment before resolving identities');
 const pending=run.output.amendment?.unresolvedMappings||[],choices=input.decisions;
 if(!choices||typeof choices!=='object'||Array.isArray(choices)||Object.keys(choices).some(key=>!pending.some(p=>p.kind+':'+p.id===key)))throw Error('Select identities from this exact amendment');
 const output=retain(run.snapshot.amendmentBase,run.output,{...(run.output.amendment.identityDecisions||{}),...choices});
 const revision=hash(output);
 await require('./revision-records.cjs').record(db,{...run,output,revision});
 await db.query('UPDATE pm_proposal.runs SET output=$2,revision=$3,approval=NULL WHERE id=$1',[id,output,revision]);
 await db.query('INSERT INTO pm_workspace.events(project,actor,action,detail) VALUES($1,$2,$3,$4)',[run.project,actor,'Reviewed amendment identities',{runId:id,previousRevision:run.revision,revision,decisions:choices,reason:input.reason}]);
 return engine.run(db,id);
}
module.exports={retain,resolve};
