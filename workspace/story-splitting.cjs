'use strict';
const {randomUUID}=require('node:crypto');
const {hash,transaction}=require('./planning-modes.cjs');
const {stableId}=require('./bootstrap/publication.cjs');
const {collection}=require('./grooming-dependencies.cjs');
const {pairs,verify}=require('./planning-v2/prerequisite-relations.cjs');
const {baseline}=require('./planning-v2/publication.cjs');
const {enqueue}=require('./planning-outbox.cjs');
const failure=(message,code='STORY_SPLIT_INVALID')=>Object.assign(Error(message),{code,status:409});
const link=(r,key)=>Number(r._links?.[key]?.href?.split('/').pop())||null;
function canonicalRelation(row){const edge=pairs([row])[0],forward={blocked:'blocks',follows:'precedes',requires:'required'};return {id:row.id,type:forward[row.type]||row.type,from:edge?.from||link(row,'from'),to:edge?.to||link(row,'to'),delay:row.delay??null,description:row.description??null};}
const activeStatus=/^(Grooming|In Development|Ready for QA|In QA|Awaiting Final Approval)$/i;
function graph(edges){
 const next=new Map();for(const e of edges){if(e.from===e.to)throw failure('Split would create a self dependency');if(!next.has(e.from))next.set(e.from,[]);next.get(e.from).push(e.to);}
 const visiting=new Set(),done=new Set();const visit=id=>{if(visiting.has(id))throw failure('Split would create a dependency cycle');if(done.has(id))return;visiting.add(id);for(const to of next.get(id)||[])visit(to);visiting.delete(id);done.add(id);};for(const id of next.keys())visit(id);
}
function effects(original,replacements,relations){
 const execution=pairs(relations),first=replacements[0].localId,last=replacements.at(-1).localId;
 const remove=execution.filter(e=>e.from===original.id||e.to===original.id);
 const native=new Map(relations.map(r=>[r.id,r])),forward={blocked:'blocks',follows:'precedes',requires:'required'};
 const add=remove.map(e=>{const r=native.get(e.id),type=forward[r.type]||r.type;return {from:e.from===original.id?last:e.from,to:e.to===original.id?first:e.to,...(type!=='blocks'?{type}:{}),...(r.delay!==undefined?{delay:r.delay}:{})};});
 for(let i=1;i<replacements.length;i++)add.push({from:replacements[i-1].localId,to:replacements[i].localId});
 graph([...execution.filter(e=>!remove.some(r=>r.id===e.id)),...add]);
 return {add,remove,unrelatedRelations:relations.filter(r=>!remove.some(e=>e.id===r.id)).map(r=>r.id)};
}
function validateStories(stories,facts){
 if(!Array.isArray(stories)||stories.length<2)throw failure('Provide at least two narrowly bounded replacement stories');
 const known=new Set(facts.map(f=>f.id)),used=new Set();
 for(const s of stories){
  if(Object.keys(s).some(key=>!['title','scope','exclusions','verificationCondition','factIds','sharedFactIds','localId','evidence'].includes(key)))throw failure('Unexpected replacement fields');
  if(!s.title?.trim()||!s.scope?.length||s.scope.some(t=>typeof t!=='string'||!t.trim())||!s.exclusions?.length||!s.verificationCondition?.trim()||!s.factIds?.length)throw failure('Every replacement needs title, included scope, exclusions, testable outcome and fact coverage');
  for(const id of s.sharedFactIds||[]){const fact=facts.find(f=>f.id===id);if(!fact||!require('./grooming-synthesis.cjs').protectedFact(fact.text))throw failure('Shared evidence must identify a known constraint or approved decision');}
  for(const id of s.factIds){if(!known.has(id)||used.has(id))throw failure('Replacement obligations must be known and allocated exactly once');used.add(id);}
 }
 if(used.size!==known.size)throw failure('Replacement proposal omits original obligations/evidence');
 if(new Set(stories.map(s=>hash(s.scope))).size!==stories.length)throw failure('Replacement scopes duplicate implementation');
 return stories;
}
async function inspect(db,projectId,storyId,tracker){
 const project=(await db.query('SELECT * FROM pm_workspace.features WHERE id=$1',[projectId])).rows[0];
 if(!project)throw failure('Project is unavailable');
 const trackerProject=Number(project.content.openProject?.id||project.content.settings?.openProjectId);
 const story=await tracker('GET','/api/v3/work_packages/'+storyId);
 if(story.id!==storyId||link(story,'project')!==trackerProject||story._links.type?.title?.toLowerCase()!=='user story'||!link(story,'parent'))throw failure('Split story ownership, type or parent changed');
 if(activeStatus.test(story._links.status?.title))throw failure('Original story has active grooming/development/QA work');
 const jobs=Object.values(project.content.jobs||{}),approvals=project.content.approvals||{};
 if(jobs.some(j=>String(j.job?.work_package_id||j.work_package_id||approvals[j.gate1]?.wp||approvals[j.gate2]?.wp)===String(storyId)&&!['cancelled','failed','dispatch_failed','succeeded','completed'].includes(j.state)))throw failure('Original story has an active execution claim');
 const inventory=await collection(tracker,'/api/v3/projects/'+trackerProject+'/work_packages?pageSize=100&filters='+encodeURIComponent(JSON.stringify([{status:{operator:'*',values:[]}}])));
 if(inventory.length>1000)throw failure('Project graph exceeds the bounded split verification capacity');
 const all=new Map();for(const item of inventory)for(const r of await collection(tracker,'/api/v3/work_packages/'+item.id+'/relations'))all.set(r.id,r);
 const relations=[...all.values()];graph(pairs(relations));
 const affected=pairs(relations).filter(e=>e.from===storyId||e.to===storyId);
 for(const edge of affected){const target=inventory.find(s=>s.id===(edge.from===storyId?edge.to:edge.from));if(!target||link(target,'project')!==trackerProject)throw failure('Split affects an external or unavailable tracker story');}
 const statuses=await collection(tracker,'/api/v3/statuses'),dispositions=statuses.filter(s=>s.isClosed===true&&/^(superseded|cancelled|canceled)$/i.test(s.name));
 const superseded=dispositions.filter(s=>/^superseded$/i.test(s.name)),supported=superseded.length===1?superseded:dispositions;
 const initial=statuses.filter(s=>s.name==='Idea'&&!s.isClosed);
 return {project,story,relations,inventory,trackerProject,disposition:supported.length===1?{id:supported[0].id,name:supported[0].name}:null,initial:initial.length===1?initial[0].id:null};
}
async function propose(pool,projectId,{storyId,packetId,stories,actor,requestKey,proposalBatchBytes=6000},tracker,generate){
 if(!actor||!requestKey||typeof requestKey!=='string'||requestKey.length>100||!Number.isSafeInteger(storyId))throw failure('A signed-in reviewer and proposal request identity are required');
 const requestHash=hash({storyId,packetId,stories:stories||null});
 const prior=(await pool.query("SELECT id,result_ref,request_hash FROM pm_planning.operations WHERE project_id=$1 AND kind='story_split' AND idempotency_key=$2",[projectId,'story-split:'+projectId+':'+requestKey])).rows[0];
 if(prior){if(prior.request_hash!==requestHash||prior.result_ref.proposal.original.id!==storyId||prior.result_ref.proposal.packetId!==packetId)throw failure('Split proposal request identity conflicts');return {id:prior.id,...prior.result_ref};}
 const packet=await require('./grooming-packet.cjs').read(packetId);
 if(!packet||packet.manifest.packetId!==packetId||packet.manifest.storyId!==storyId)throw failure('Retained context-limit evidence packet is unavailable');
 const current=await inspect(pool,projectId,storyId,tracker);
 if(packet.manifest.project!==current.story._links.project.href)throw failure('Evidence packet belongs to another project');
 const overflow=(await pool.query("SELECT result_ref FROM pm_planning.operations WHERE project_id=$1 AND kind='grooming_context_limit' AND result_ref->>'packetId'=$2 ORDER BY created_at DESC LIMIT 1",[projectId,packetId])).rows[0]?.result_ref;
 if(!overflow?.splitEligible)throw failure('Only a retained post-synthesis context-limit outcome permits split review');
 // Original scope is an obligation too. Chunking bounds proposal generation without
 // requiring the rejected grooming packet to fit one inference call.
 const factChunkBytes=Math.max(64,Math.min(1200,proposalBatchBytes-256));
 const originalFacts=require('./grooming-evidence.cjs').chunks(packet.originalDescription||packet.description,factChunkBytes).map((text,i)=>({id:'O'+(i+1),text,sourceIds:[]}));
 const facts=[...originalFacts,...packet.notes.flatMap((note,i)=>require('./grooming-evidence.cjs').chunks(note,factChunkBytes).map((text,chunk)=>({id:'F'+(i+1)+'.'+(chunk+1),text,sourceIds:[...note.matchAll(/\[(S\d+)\]/g)].map(m=>m[1])})))];
 const proposalDeadline=require('./timeout-policy.cjs').deadline('grooming.splitProposal');
 if(!stories){if(!generate)throw failure('Split proposal model binding is unavailable');stories=[];for(let index=0;index<facts.length;){if(Date.now()>proposalDeadline)throw failure('Split proposal exceeded the existing inference deadline; no tracker changes were made');let batch=[],size=0;while(index<facts.length&&size+Buffer.byteLength(JSON.stringify(facts[index]))<proposalBatchBytes){const f=facts[index++];batch.push(f);size+=Buffer.byteLength(JSON.stringify(f));}if(!batch.length)throw failure('An individual retained fact exceeds bounded split proposal capacity');const output=await generate({title:current.story.subject,facts:batch});stories.push(...output.stories);}}
 validateStories(stories,facts);
 const authority=await require('./story-split-authority.cjs').inspect(pool,current.project,storyId);
 if(packet.originalDescription&&!current.story.description?.raw?.includes(packet.originalDescription))throw failure('Original scope changed after evidence review');
 const id=randomUUID();stories=stories.map((s,i)=>({...s,localId:stableId(id+':replacement:'+i),evidence:facts.filter(f=>s.factIds.includes(f.id)||(s.sharedFactIds||[]).includes(f.id))}));
 const changes=effects(current.story,stories,current.relations);
 const affectedRelations=current.relations.filter(r=>link(r,'from')===storyId||link(r,'to')===storyId).map(canonicalRelation).sort((a,b)=>a.id-b.id);
 const original={id:storyId,revision:current.story.lockVersion,baseline:baseline(current.story)};
 const proposal={version:1,revision:1,projectId,trackerProject:current.trackerProject,packetId,localId:authority.localId,runId:authority.runId||null,authority,original,stories,facts,relationSnapshot:affectedRelations,changes,disposition:current.disposition,initialStatus:current.initial,limitations:current.disposition&&current.initial?[]:['Application requires one supported Superseded/Cancelled status and one open Idea status. The original will never be marked delivered.']};
 if(authority.kind==='foundation')authority.prepared=require('./story-split-authority.cjs').prepareFoundation(current.project,authority,stories,id);
 proposal.hash=hash(proposal);
 const record={phase:'proposed',proposal,affectedIds:[storyId,...new Set(changes.remove.flatMap(e=>[e.from,e.to]))],receipts:{replacements:[],relations:[],removed:[]}};
 await pool.query(`INSERT INTO pm_planning.operations(id,project_id,kind,idempotency_key,request_hash,status,max_attempts,result_ref,finished_at)
  VALUES($1,$2,'story_split',$3,$4,'succeeded',1,$5,now())`,[id,projectId,'story-split:'+projectId+':'+requestKey,requestHash,record]);
 return {id,...record};
}
async function get(pool,project,id){const op=(await pool.query("SELECT * FROM pm_planning.operations WHERE id=$1 AND project_id=$2 AND kind='story_split'",[id,project])).rows[0];if(!op)throw failure('Split proposal is outside this project');return op;}
async function decide(pool,project,{id,proposalHash,confirm,actor},tracker){
 if(!actor||typeof confirm!=='boolean')throw failure('Explicit reviewer confirmation or rejection is required');
 const db=await pool.connect();try{return await transaction(db,async()=>{
  await db.query('SELECT id FROM pm_planning.operations WHERE id=$1 FOR UPDATE',[id]);const op=await get(db,project,id),state=op.result_ref,p=state.proposal;
  if(p.hash!==proposalHash)throw failure('Review the exact current proposal revision before confirmation');
  if(['applying','complete'].includes(state.phase)&&confirm){if(state.phase==='applying')await db.query("UPDATE pm_planning.event_outbox SET status='pending',attempts=0,next_attempt_at=now() WHERE operation_id=$1 AND topic='story_split_apply' AND status='failed'",[id]);return {id,...state,replayed:true};}
  if(state.phase!=='proposed')throw failure('This proposal was already rejected; generate a fresh revision');
  if(!confirm){state.phase='rejected';await db.query('UPDATE pm_planning.operations SET result_ref=$2 WHERE id=$1',[id,state]);return {id,...state};}
  if(p.limitations.length)throw failure(p.limitations.join(' '));
  await db.query('SELECT pg_advisory_xact_lock(hashtext($1))',['split-project:'+project]);
  const mode=await require('./planning-modes.cjs').lockProjectMode(db,project);if(mode.draining)throw failure('Complete the existing mode transition before confirming a split');
  if((await require('./story-substitutions.cjs').records(db,project)).some(r=>r.proposal.original.id===p.original.id&&r.id!==id))throw failure('Original story already has a confirmed substitution');
  const current=await inspect(db,project,p.original.id,tracker);
  if(hash(baseline(current.story))!==hash(p.original.baseline)||hash(current.relations.filter(r=>link(r,'from')===p.original.id||link(r,'to')===p.original.id).map(canonicalRelation).sort((a,b)=>a.id-b.id))!==hash(p.relationSnapshot))throw failure('Original story or affected relations changed. Review and confirm a fresh preview.','STORY_SPLIT_STALE');
  if(hash(current.disposition)!==hash(p.disposition)||current.initial!==p.initialStatus)throw failure('Tracker lifecycle changed; refresh split preview');
  require('./story-split-authority.cjs').authorize(current.project,actor);
  if(p.authority&&(await require('./story-split-authority.cjs').inspect(db,current.project,p.original.id)).pin!==p.authority.pin)throw failure('Planning authority changed; review and confirm a fresh preview');
  validateStories(p.stories,p.facts);effects(current.story,p.stories,current.relations);
  for(const story of current.inventory.filter(s=>state.affectedIds.includes(s.id)))if(activeStatus.test(story._links.status?.title))throw failure('Affected story has active execution; split cannot race it');
  state.phase='applying';state.confirmation={actor,proposalHash,at:new Date().toISOString()};
  await db.query('UPDATE pm_planning.operations SET result_ref=$2 WHERE id=$1',[id,state]);
  await enqueue(db,{operationId:id,projectId:project,topic:'story_split_apply',key:'story-split-apply:'+id,body:{proposalHash}});
  return {id,...state};
 });}finally{db.release();}
}
module.exports={canonicalRelation,graph,effects,validateStories,inspect,propose,get,decide};

async function apply(pool,event,client){
 const {assertOwner}=require('./story-split-delivery.cjs');
 const tracker=async(method,...args)=>{
  if(method!=='GET')await assertOwner(connection,event);
  require('./project-control.cjs').check();
  return client(method,...args);
 };
 const connection=await pool.connect(),lockKey='story-split:'+event.operation_id;
 try{
  if(!(await connection.query('SELECT pg_try_advisory_lock(hashtext($1)) AS ok',[lockKey])).rows[0]?.ok)throw failure('Split application is already running');
  if(!(await connection.query('SELECT pg_try_advisory_lock(hashtext($1)) AS ok',['publish-project:'+event.project_id])).rows[0]?.ok)throw failure('Project publication is already running; split remains fenced');
  const op=await get(connection,event.project_id,event.operation_id),state=op.result_ref,p=state.proposal;state.id=op.id;
  if(state.phase==='complete')return {id:op.id,...state,replayed:true};
  if(state.phase!=='applying'||state.confirmation?.proposalHash!==p.hash||event.body.proposalHash!==p.hash)throw failure('An exact confirmed proposal is required before tracker writes');
  if(p.authority){const current=(await connection.query('SELECT * FROM pm_workspace.features WHERE id=$1',[event.project_id])).rows[0];if(!current||Number(current.content.openProject?.id||current.content.settings?.openProjectId)!==p.trackerProject)throw failure('Project ownership/destination changed after confirmation');require('./story-split-authority.cjs').authorize(current,state.confirmation.actor);if((await require('./story-split-authority.cjs').inspect(connection,current,p.original.id)).pin!==p.authority.pin)throw failure('Planning authority changed after confirmation; refresh the split preview');}
  const persist=async()=>{await assertOwner(connection,event);await connection.query('UPDATE pm_planning.operations SET result_ref=$2 WHERE id=$1',[op.id,state]);};
  const read=async id=>{const row=await tracker('GET','/api/v3/work_packages/'+id);if(link(row,'project')!==p.trackerProject)throw failure('Split tracker ownership changed');return row;};
  const retained=await require('./grooming-packet.cjs').read(p.packetId);if(!retained)throw failure('Retained split evidence is unavailable');state.evidenceSources=retained.manifest.sources;
  const original=await read(p.original.id);
  const finalizedText=p.original.baseline.description+'\n\nSuperseded by confirmed sequential replacements: '+state.receipts.replacements.filter(r=>r?.id).map(r=>'#'+r.id).join(' → ')+'\nImplementation is recorded on the replacements; this story is not delivered.\nAuto-PM split: '+op.id;
  if(!state.receipts.original&&!(original.description?.raw===finalizedText&&link(original,'status')===p.disposition.id)&&hash(baseline(original))!==hash(p.original.baseline))throw failure('Original story changed after confirmation; operation remains fenced');
  if(activeStatus.test(original._links.status?.title))throw failure('Original story has active work; split remains fenced');
  const inventory=()=>collection(tracker,'/api/v3/projects/'+p.trackerProject+'/work_packages?pageSize=100&filters='+encodeURIComponent(JSON.stringify([{status:{operator:'*',values:[]}}])));
  for(const [index,s]of p.stories.entries()){
   const marker='Auto-PM split replacement: '+op.id+':'+s.localId;
   const canonical=p.authority?.prepared?.state.nodes.find(node=>node.id===s.localId);
   const description=[s.scope.join('\n'), '## Exclusions',...s.exclusions,'## Verification condition',s.verificationCondition,'## Applicable retained evidence',...s.evidence.map(f=>f.text),'Evidence mapping inherited from: '+p.packetId,...(canonical?['Auto-PM canonical metadata: '+JSON.stringify({kind:canonical.kind,purpose:canonical.purpose,root:'EP-00',revision:canonical.revision}),'Auto-PM-ID: '+s.localId]:[]),marker].join('\n\n');
   const find=async()=>{const matches=(await inventory()).filter(r=>(r.description?.raw||'').split('\n').includes(marker));if(matches.length>1)throw failure('Duplicate split replacement identities require reconciliation');return matches[0];};
   let row=await find(),receipt=state.receipts.replacements[index];
   if(!row){
    if(receipt?.sent)throw failure('Earlier replacement create is ambiguous; reconcile its stable marker before retrying a create');
    state.receipts.replacements[index]={sent:true,localId:s.localId};await persist();
    try{row=await tracker('POST','/api/v3/work_packages',{subject:s.title,description:{format:'markdown',raw:description},_links:{project:{href:'/api/v3/projects/'+p.trackerProject},parent:{href:'/api/v3/work_packages/'+p.original.baseline.parent},type:{href:'/api/v3/types/'+p.original.baseline.type},status:{href:'/api/v3/statuses/'+p.disposition.id}}});}
    catch(error){row=await find();if(!row)throw error;}
   }
   row=await read(row.id);
   let scopedPacket;
   if(receipt?.packetId){scopedPacket=await require('./grooming-packet.cjs').read(receipt.packetId);if(!scopedPacket)throw failure('Scoped replacement evidence is temporarily unavailable');}
   else{if(row.description?.raw!==description)throw failure('Replacement changed before its scoped evidence was retained');scopedPacket=await require('./grooming-packet.cjs').replacement(retained,row,s,op.id);state.receipts.replacements[index]={...state.receipts.replacements[index],id:row.id,packetId:scopedPacket.manifest.packetId};await persist();}
   const publishedDescription=description+'\n\n<!-- auto-pm:evidence-packet:'+scopedPacket.manifest.packetId+' -->';
   if(row.description?.raw===description){try{await tracker('PATCH','/api/v3/work_packages/'+row.id,{lockVersion:row.lockVersion,description:{format:'markdown',raw:publishedDescription}});}catch(error){if((await read(row.id)).description?.raw!==publishedDescription)throw error;}row=await read(row.id);}
   if(row.subject!==s.title||row.description?.raw!==publishedDescription||link(row,'parent')!==p.original.baseline.parent||link(row,'type')!==p.original.baseline.type)throw failure('Replacement content or hierarchy changed; edits preserved');
   if(receipt?.id&&receipt.id!==row.id)throw failure('Replacement tracker identity changed');
   state.receipts.replacements[index]={...state.receipts.replacements[index],id:row.id,localId:s.localId,baseline:baseline(row),verified:true};
   if(!state.affectedIds.includes(row.id))state.affectedIds.push(row.id);await persist();
  }
  const native=new Map(p.stories.map((s,i)=>[s.localId,state.receipts.replacements[i].id]));
  const edges=p.changes.add.map(e=>({...e,from:native.get(e.from)||e.from,to:native.get(e.to)||e.to}));
  // Install and verify every replacement edge before removing an original edge.
  const relations=await verify(tracker,edges,{write:true,beforeWrite:async edge=>{state.pendingRelation=edge;await persist();}});
  state.receipts.relations=relations;delete state.pendingRelation;await persist();
  for(const old of p.changes.remove){
   const rows=await collection(tracker,'/api/v3/work_packages/'+p.original.id+'/relations');
   const current=rows.find(r=>r.id===old.id);
   if(current){const expected=p.relationSnapshot.find(r=>r.id===old.id);if(hash(canonicalRelation(current))!==hash(expected))throw failure('Original relation changed after confirmation; preserve it and refresh preview');
    await verify(tracker,edges);try{await tracker('DELETE','/api/v3/relations/'+old.id);}catch(error){if((await collection(tracker,'/api/v3/work_packages/'+p.original.id+'/relations')).some(r=>r.id===old.id))throw error;}
   }
   if((await collection(tracker,'/api/v3/work_packages/'+p.original.id+'/relations')).some(r=>r.id===old.id))throw failure('Obsolete relation removal did not verify');
   if(!state.receipts.removed.includes(old.id))state.receipts.removed.push(old.id);await persist();
  }
  const replacementLinks=state.receipts.replacements.map(r=>'#'+r.id).join(' → '),supersededDescription=p.original.baseline.description+'\n\nSuperseded by confirmed sequential replacements: '+replacementLinks+'\nImplementation is recorded on the replacements; this story is not delivered.\nAuto-PM split: '+op.id;
  let current=await read(p.original.id);
  if(current.description?.raw!==supersededDescription||link(current,'status')!==p.disposition.id){
   if(hash(baseline(current))!==hash(p.original.baseline))throw failure('Original story changed before its superseded disposition');
   try{await tracker('PATCH','/api/v3/work_packages/'+current.id,{lockVersion:current.lockVersion,description:{format:'markdown',raw:supersededDescription},_links:{status:{href:'/api/v3/statuses/'+p.disposition.id}}});}catch(error){current=await read(current.id);if(current.description?.raw!==supersededDescription||link(current,'status')!==p.disposition.id)throw error;}
  }
  current=await read(p.original.id);if(current.description?.raw!==supersededDescription||link(current,'status')!==p.disposition.id)throw failure('Original disposition did not verify');
  state.receipts.original={id:current.id,baseline:baseline(current),verified:true};await persist();
  state.receipts.metadata??=[];
  for(const patch of p.authority?.prepared?.metadataChanges||[]){
   let row=await read(patch.trackerId);
   const expected=patch.before.description.replace(/^Auto-PM canonical metadata: (.+)$/m,(_line,data)=>'Auto-PM canonical metadata: '+JSON.stringify({...JSON.parse(data),revision:patch.revision}));
   if(row.description?.raw!==expected){if(row.subject!==patch.before.subject||row.description?.raw!==patch.before.description||link(row,'parent')!==patch.before.parent||link(row,'type')!==patch.before.type)throw failure('Affected managed scope changed; preserve it and refresh the split review');try{await tracker('PATCH','/api/v3/work_packages/'+row.id,{lockVersion:row.lockVersion,description:{format:'markdown',raw:expected}});}catch(error){if((await read(row.id)).description?.raw!==expected)throw error;}}
   row=await read(row.id);if(row.description?.raw!==expected)throw failure('Managed dependency metadata revision did not verify');
   state.receipts.metadata=state.receipts.metadata.filter(r=>r.id!==row.id).concat([{id:row.id,baseline:baseline(row),verified:true}]);await persist();
  }
  // Replacement tracker status is kept non-executable until graph installation and
  // original disposition have verified. Admission remains fenced through this loop.
  for(const receipt of state.receipts.replacements){let row=await read(receipt.id);if(link(row,'status')!==p.initialStatus){if(link(row,'status')!==p.disposition.id)throw failure('Replacement status changed during application');try{await tracker('PATCH','/api/v3/work_packages/'+row.id,{lockVersion:row.lockVersion,_links:{status:{href:'/api/v3/statuses/'+p.initialStatus}}});}catch(error){if(link(await read(row.id),'status')!==p.initialStatus)throw error;}}row=await read(row.id);if(link(row,'status')!==p.initialStatus)throw failure('Replacement initial status did not verify');receipt.baseline=baseline(row);await persist();}
  await verify(tracker,edges);
  const finalRelations=await collection(tracker,'/api/v3/work_packages/'+p.original.id+'/relations');
  if(pairs(finalRelations).some(e=>e.from===p.original.id||e.to===p.original.id))throw failure('Original acquired new execution relations; operation remains fenced');
  for(const prior of p.relationSnapshot.filter(r=>!p.changes.remove.some(e=>e.id===r.id)))if(!finalRelations.some(r=>hash(canonicalRelation(r))===hash(prior)))throw failure('Unrelated original relation changed during split');
  if(p.authority?.kind==='foundation'){
   const currentProject=(await connection.query('SELECT * FROM pm_workspace.features WHERE id=$1',[event.project_id])).rows[0],projected=structuredClone(currentProject);
   // Build the exact current projection for the existing actor-specific protection
   // verifier. Its evidence, rather than a caller boolean, authorizes release.
   const trial=structuredClone(state);trial.receipts.protection=currentProject.content.foundationExecution.migration.protection;
   await require('./story-split-authority.cjs').commit(connection,projected,trial);
   state.receipts.protection=await require('./foundation-projection-protection.cjs').verify(projected);await persist();
  }
  await transaction(connection,async()=>{
   await assertOwner(connection,event,true);
   const project=(await connection.query('SELECT * FROM pm_workspace.features WHERE id=$1 FOR UPDATE',[event.project_id])).rows[0];
   if(p.authority&&(await require('./story-split-authority.cjs').inspect(connection,project,p.original.id)).pin!==p.authority.pin)throw failure('Planning authority changed during application; preserve current planning and reconcile this fenced split');
   project.content.items??={};const binding=project.content.bootstrap?.workPackages?.[String(p.original.id)];
   for(const [index,s]of p.stories.entries()){
    const receipt=state.receipts.replacements[index];
    const owned=(await connection.query('SELECT project FROM pm_workspace.package_links WHERE wp_id=$1',[receipt.id])).rows[0];if(owned&&owned.project!==event.project_id)throw failure('Replacement ownership conflicts');
    await connection.query('INSERT INTO pm_workspace.package_links(wp_id,project) VALUES($1,$2) ON CONFLICT DO NOTHING',[receipt.id,event.project_id]);
    project.content.items['split:'+s.localId]={id:receipt.id,title:s.title,type:'User Story',revision:String(receipt.baseline.lockVersion),splitOperation:op.id};
    if(binding)project.content.bootstrap.workPackages[String(receipt.id)]={...binding,localId:s.localId,splitOperation:op.id};
    if(p.runId)await connection.query("INSERT INTO pm_proposal.receipts(local_id,run,tracker_id,baseline,state) VALUES($1,$2,$3,$4,'confirmed') ON CONFLICT(local_id) DO UPDATE SET tracker_id=excluded.tracker_id,baseline=excluded.baseline,state='confirmed'",[s.localId,p.runId,receipt.id,receipt.baseline]);
   }
   if(binding)Object.assign(binding,{supersededBy:state.receipts.replacements.map(r=>r.id),splitOperation:op.id});
   await require('./story-split-authority.cjs').commit(connection,project,state);
   await connection.query('UPDATE pm_workspace.features SET content=$2,version=version+1,updated_at=now() WHERE id=$1',[event.project_id,project.content]);
   // The current receipt records the explicit superseded disposition; approved
   // historical plan snapshots and revision records are never rewritten.
   if(p.runId)await connection.query('UPDATE pm_proposal.receipts SET baseline=$2,detail=$3 WHERE local_id=$1',[p.localId,state.receipts.original.baseline,{supersededBy:state.receipts.replacements.map(r=>r.localId),splitOperation:op.id}]);
   state.phase='complete';delete state.error;state.completedAt=new Date().toISOString();await persist();
   await connection.query('INSERT INTO pm_workspace.events(project,actor,action,detail) VALUES($1,$2,$3,$4)',[event.project_id,state.confirmation.actor,'Applied confirmed local story substitution',{id:op.id,proposalHash:p.hash,original:p.original.id,replacements:state.receipts.replacements.map(r=>r.id),relations}]);
  });
  return {id:op.id,...state};
 }finally{await connection.query('SELECT pg_advisory_unlock(hashtext($1))',['publish-project:'+event.project_id]).catch(()=>{});await connection.query('SELECT pg_advisory_unlock(hashtext($1))',[lockKey]).catch(()=>{});connection.release();}
}
module.exports.apply=apply;

const proposalSchema={type:'object',additionalProperties:false,required:['stories'],properties:{stories:{type:'array',minItems:1,maxItems:12,items:{type:'object',additionalProperties:false,required:['title','scope','exclusions','verificationCondition','factIds','sharedFactIds'],properties:{title:{type:'string',minLength:1},scope:{type:'array',minItems:1,items:{type:'string'}},exclusions:{type:'array',minItems:1,items:{type:'string'}},verificationCondition:{type:'string',minLength:1},factIds:{type:'array',minItems:1,items:{type:'string'}},sharedFactIds:{type:'array',items:{type:'string'}}}}}}};
module.exports.proposalSchema=proposalSchema;
