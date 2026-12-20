const {hash}=require('../planning-modes.cjs');
const engine=require('./engine.cjs');
const intents=require('./publication-intents.cjs');
const marker=id=>'Auto-PM-ID: '+id;
function client(options={}){
 const request=require('../project-tracker.cjs').client(options);
 return async(method,path,body)=>require('../live-desk-systems.cjs').run({system:'openproject',trackerProjectId:body?._links?.project?.href?.split('/').pop(),label:method==='GET'?'Reading OpenProject context':body?._links?.status?'Updating OpenProject status':method==='POST'?'Creating OpenProject work item':'Updating OpenProject work item'},()=>request(method,path,body));
}
const linkId=(row,key)=>Number(row._links?.[key]?.href?.split('/').pop())||null;
function baseline(row){return {id:row.id,subject:row.subject,description:row.description?.raw||'',parent:linkId(row,'parent'),project:linkId(row,'project'),type:linkId(row,'type'),status:linkId(row,'status'),lockVersion:row.lockVersion,externalFields:Object.fromEntries(Object.entries(row).filter(([key])=>!['_links','_embedded','id','subject','description','lockVersion','updatedAt','createdAt'].includes(key))),externalLinks:Object.fromEntries(Object.entries(row._links||{}).filter(([key])=>['priority','assignee','responsible','version','category','author'].includes(key)).map(([key,value])=>[key,value?.href||null]))};}
function unchanged(previous,current){return Object.keys(previous).filter(key=>key!=='lockVersion').every(key=>hash(previous[key])===hash(current[key]));}
const ownedFields=Object.freeze(['id','subject','description','parent','project','type','status']);
function ownedUnchanged(previous,current){return !!previous&&!!current&&ownedFields.every(key=>Object.hasOwn(previous,key)&&Object.hasOwn(current,key)&&hash(previous[key])===hash(current[key]));}
async function automaticParentScheduling(db,call,receipt,row,runId){
 const previous=receipt.baseline,current=baseline(row);
 if(previous?.externalFields?.scheduleManually!==true||current.externalFields.scheduleManually!==false)return false;
 const normalized={...current,externalFields:{...current.externalFields,scheduleManually:true}};
 if(!unchanged(previous,normalized))return false;
 const children=new Set((row._links?.children||[]).map(child=>Number(child.href?.split('/').pop())));
 if(!children.size)return false;
 const activities=await collection(call,'/api/v3/work_packages/'+row.id+'/activities');
 const latest=activities.reduce((last,activity)=>!last||activity.id>last.id?activity:last,null);
 const match=latest?.comment?.raw?.trim().match(/^_Updated automatically by changing values within child work package #(\d+)_$/);
 if(!match||!children.has(Number(match[1]))||latest.details?.length!==1||latest.details[0].raw!=='Scheduling mode set to Automatic')return false;
 const owned=await db.query("SELECT tracker_id FROM pm_proposal.receipts WHERE run=$1 AND tracker_id=$2 AND state='confirmed'",[runId,Number(match[1])]);
 return owned.rows.length===1;
}
async function collection(call,path){let rows=[],next=path;const seen=new Set();while(next){if(seen.has(next))throw Error('Pagination cycle');seen.add(next);const data=await call('GET',next);if(!Array.isArray(data._embedded?.elements))throw Error('Incomplete OpenProject inventory');rows.push(...data._embedded.elements);next=data._links?.nextByOffset?.href||null;if(!next&&data.total!==undefined&&rows.length<data.total)throw Error('Incomplete OpenProject inventory');}return rows;}
async function preview(db,id){const r=await engine.run(db,id);await require('./revision-records.cjs').verify(db,r);await engine.fresh(db,r);if(!r.approval||r.approval.revision!==r.revision)throw Error('Approve the exact story plan before publication');if(r.stage!=='stories')throw Error('Select a story plan');const parent=await engine.run(db,r.parent);if(parent.stage!=='consolidation')throw Error('Approve consolidated Epics and regenerate this story plan before publication');if(!parent.approval||parent.approval.revision!==parent.revision)throw Error('Approve the current Epic proposal');const epic=parent.output.epics.find(e=>e.id===r.snapshot.epic.id);const p=await engine.project(db,r.project),destination=Number(p.content.openProject?.id||p.content.settings?.openProjectId);if(!Number.isSafeInteger(destination)||destination<1)throw Error('Bind an OpenProject destination before publication');const verified=require('./verified-plan.cjs'),{validation,plans}=await verified.load(db,r.parent);verified.assertExecutable(validation);if(!plans.every(run=>verified.approved(run,validation)))throw Error('Approve every current story plan against the exact delivery graph before publication');return {run:r,projectId:destination,epic,stories:r.output.stories,validation};}
async function publish(db,id,call,afterReceipt=async()=>{}){
 const runRecord=await engine.run(db,id),lockKey='publish-project:'+runRecord.project;
 call??=client({featureId:runRecord.project});
 const locked=(await db.query('SELECT pg_try_advisory_lock(hashtext($1)) AS ok',[lockKey])).rows[0].ok;if(!locked)throw Error('Publication already running');
 const receipts=[];
 try{
  const scope=require('../feature-tracker-scope.cjs');
  const featureBinding=await scope.parentBinding(db,runRecord.project);
  const plan=await preview(db,id);
  if(featureBinding&&featureBinding.trackerProjectId!==plan.projectId)throw Error('Feature publication destination changed. Reload before publishing.');
  await require('../story-substitutions.cjs').publicationGuard(db,plan.run.project,plan.stories.map(s=>s.id));
  const destinationProject=await engine.project(db,plan.run.project);
  const workstreams=require('../ux-delivery/publication.cjs');
  await workstreams.preflight(db,destinationProject,plan.stories);
  await require('../project-types.cjs').ensureBinding(db,destinationProject,call);
  const hasLocalSetup=destinationProject.content.bootstrap?.approvedArtifacts?.['development-plan']?.content.foundation.length>0;
  if(destinationProject.content.bootstrap?.manifest&&(!plan.run.snapshot.sharedFoundation||hasLocalSetup))await require('../bootstrap/readiness.cjs').inspectMilestone(destinationProject,call);
  await db.query('UPDATE pm_proposal.runs SET approval=$2 WHERE id=$1',[id,{...plan.run.approval,publication:{...(plan.run.approval.publication||{}),state:'incomplete',previousDeliveryRevision:plan.run.approval.publication?.deliveryRevision||null,deliveryRevision:null}}]);
  const types=await collection(call,'/api/v3/projects/'+plan.projectId+'/types'),statuses=await collection(call,'/api/v3/statuses');
  const find=(rows,name)=>{const matches=rows.filter(x=>x.name.toLowerCase()===name);if(matches.length!==1)throw Error('Expected one OpenProject '+name);return matches[0].id;};
  const epicType=find(types,'epic'),storyType=find(types,'user story'),idea=find(statuses,'idea');
  let inventory=await collection(call,'/api/v3/projects/'+plan.projectId+'/work_packages?pageSize=100&filters='+encodeURIComponent(JSON.stringify([{status:{operator:'*',values:[]}}])));
  const items=[{...plan.epic,type:epicType,parent:null},...plan.stories.map(s=>({...s,type:storyType,parent:plan.epic.id}))];
  for(const item of items){
   const current=await engine.run(db,id);if(current.revision!==plan.run.revision||current.approval?.revision!==current.revision)throw Error('STALE: story approval changed during publication');await engine.fresh(db,current);if((await require('./verified-plan.cjs').load(db,current.parent)).validation.revision!==plan.validation.revision)throw Error('STALE: delivery graph changed during publication');
   const receipt=(await db.query('SELECT * FROM pm_proposal.receipts WHERE local_id=$1',[item.id])).rows[0];
   const parent=item.parent?receipts.find(x=>x.localId===item.parent)?.trackerId:null;
   if(item.parent&&!parent)throw Error('Parent receipt missing');
   const description=[item.parent?item.outcome:require('../epic-description.cjs').summary(item),...(item.acceptanceCriteria||[]).map((c,i)=>'Acceptance '+(i+1)+': '+c),...(item.scope||[]),...(item.exclusions?.length?['Excluded scope: '+item.exclusions.join('; ')]:[]),...(item.verificationCondition?['Verification condition: '+item.verificationCondition]:[]),item.storyGuidance||'',...(item.groomingQuestions||[]).map(q=>'Question for story grooming: '+q),...(item.dependencies||[]).map(id=>'Draft story prerequisite: '+id),...item.references.map(x=>{const section=plan.run.snapshot.sections.find(s=>s.sectionId===x.sectionId),source=plan.run.snapshot.sources.find(s=>s.id===section?.sourceId);return require('../public-origins.cjs').documentLink('/doc/'+section.sourceId,source?.title||'Source documentation');}),...Object.entries(plan.run.approval.outlineRecords||{}).map(([name,page])=>require('../public-origins.cjs').documentLink(page.url,name[0].toUpperCase()+name.slice(1))),marker(item.id)].filter(Boolean).join('\n\n');
   const expected={subject:item.title,description:{format:'markdown',raw:description},_links:{project:{href:'/api/v3/projects/'+plan.projectId},type:{href:'/api/v3/types/'+item.type},status:{href:'/api/v3/statuses/'+idea},...(parent?{parent:{href:'/api/v3/work_packages/'+parent}}:{})}};
   try{
    const matches=inventory.filter(row=>(row.description?.raw||'').split(/\r?\n/).includes(marker(item.id)));
    if(matches.length>1){await intents.conflict(db,item.id,{code:'DUPLICATE_MARKER',ids:matches.map(r=>r.id)});throw Error('CONFLICT: multiple OpenProject items contain the local UUID');}
    let row=matches[0];
    if(receipt?.tracker_id&&row&&row.id!==Number(receipt.tracker_id))throw Error('CONFLICT: saved ID and UUID marker identify different items');
    if(receipt?.tracker_id){
     if(featureBinding)await scope.assertOwned(db,plan.run.project,Number(receipt.tracker_id));
     row=await call('GET','/api/v3/work_packages/'+receipt.tracker_id);
     // Preserve tracker-owned metadata. Publication writes only the approved content/hierarchy/status.
     // Amendments still use the latest lockVersion, so concurrent owned-field changes remain fenced.
     if(!ownedUnchanged(receipt.baseline,baseline(row))){
      const intent=(await db.query('SELECT state,payload_hash FROM pm_proposal.write_intents WHERE resource_id=$1',[item.id])).rows[0],actual=baseline(row),target=baseline({...expected,id:row.id,lockVersion:row.lockVersion});
      const recovered=intent?.state==='sent'&&intent.payload_hash===hash(expected)&&ownedUnchanged(actual,target);
      if(!recovered)throw Error('CONFLICT: OpenProject item edited externally; edits preserved');
     }
    }
    else if(row){const b=baseline(row);if(b.subject!==item.title||b.description!==description||b.parent!==parent||b.project!==plan.projectId||b.type!==item.type||b.status!==idea)throw Error('CONFLICT: recovered OpenProject item differs from approved content');}
    else if(!row){
     await db.query("INSERT INTO pm_proposal.receipts(local_id,run,state,detail) VALUES($1,$2,'creating',$3) ON CONFLICT(local_id) DO UPDATE SET state='creating'",[item.id,id,{marker:marker(item.id)}]);
     const intent=await intents.reserve(db,item.id,id,expected);
     await intents.sent(db,intent);require('./fault-injection.cjs').checkpoint('after-intent-sent');
     row=await call('POST','/api/v3/work_packages',expected);require('./fault-injection.cjs').checkpoint('after-tracker-create');row=await call('GET','/api/v3/work_packages/'+row.id);inventory.push(row);
    }
    if(receipt?.tracker_id&&plan.run.snapshot.amendmentBase&&ownedUnchanged(receipt.baseline,baseline(row))){
     const b=baseline(row),target=baseline({...expected,id:row.id,lockVersion:row.lockVersion});
     if(['subject','description','parent','project','type','status'].some(k=>b[k]!==target[k])){
      const intent=await intents.amendment(db,item.id,id,expected,plan.run.project,receipt.baseline);await intents.sent(db,intent);
      await call('PATCH','/api/v3/work_packages/'+row.id,{...expected,lockVersion:row.lockVersion});row=await call('GET','/api/v3/work_packages/'+row.id);
     }
    }
    const b=baseline(row);if(b.subject!==item.title||b.description!==description)throw Error('CONFLICT: approved content differs from published item; explicit reconciliation required');if(b.project!==plan.projectId||b.type!==item.type||(b.parent!==parent||b.status!==idea))throw Error('CONFLICT: unexpected hierarchy or status');
    if(item.parent)await workstreams.bind(db,destinationProject,item,row.id);
    await db.query("INSERT INTO pm_proposal.receipts(local_id,run,tracker_id,baseline,state) VALUES($1,$2,$3,$4,'confirmed') ON CONFLICT(local_id) DO UPDATE SET tracker_id=excluded.tracker_id,baseline=excluded.baseline,state='confirmed',detail=NULL",[item.id,id,row.id,b]);
    if(featureBinding)await require('../feature-tracker-scope.cjs').recordPackage(db,plan.run.project,row.id);
    await intents.resolve(db,item.id,row.id);
    receipts.push({localId:item.id,trackerId:row.id,state:'confirmed'});await afterReceipt(receipts);require('./fault-injection.cjs').checkpoint('after-receipt');
   }catch(error){await db.query("INSERT INTO pm_proposal.receipts(local_id,run,state,detail) VALUES($1,$2,'conflict',$3) ON CONFLICT(local_id) DO UPDATE SET state='conflict',detail=excluded.detail",[item.id,id,{error:error.message}]);return {state:'partial',receipts,error:error.message};}
  }
  const allReceipts=(await db.query('SELECT * FROM pm_proposal.receipts WHERE local_id=ANY($1::uuid[])',[plan.validation.nodes.filter(n=>n.executable).map(n=>n.id)])).rows;
  const byLocal=new Map(allReceipts.filter(r=>r.state==='confirmed').map(r=>[r.local_id,Number(r.tracker_id)]));
  const required=plan.validation.edges.filter(e=>plan.validation.nodes.some(n=>n.id===e.producer&&n.executable)&&plan.stories.some(s=>s.id===e.consumer));
  if(required.some(e=>!byLocal.has(e.producer)||!byLocal.has(e.consumer)))return {state:'partial',phase:'relations_pending',receipts,error:'Publish all prerequisite story plans, then resume publication to verify native relations.'};
  const relationId=edge=>require('../bootstrap/publication.cjs').stableId(plan.run.project+':relation:'+edge.from+':'+edge.to);
  const relationEdges=required.map(e=>({from:byLocal.get(e.producer),to:byLocal.get(e.consumer)}));
  const relations=await require('./prerequisite-relations.cjs').verify(call,relationEdges,{write:true,
   beforeWrite:async edge=>{const intent=await intents.reserve(db,relationId(edge),id,{type:'blocks',...edge});await intents.sent(db,intent);},
   afterWrite:async(edge,nativeId)=>intents.resolve(db,relationId(edge),nativeId)});
  const current=await engine.run(db,id),latest=await require('./verified-plan.cjs').load(db,current.parent);
  if(latest.validation.revision!==plan.validation.revision)throw Error('STALE: delivery graph changed during relation publication');
  const finalInventory=await collection(call,'/api/v3/projects/'+plan.projectId+'/work_packages?pageSize=100&filters='+encodeURIComponent(JSON.stringify([{status:{operator:'*',values:[]}}])));
  for(const item of items){const matches=finalInventory.filter(row=>(row.description?.raw||'').split(/\r?\n/).includes(marker(item.id)));if(matches.length!==1){await intents.conflict(db,item.id,{code:'FINAL_MARKER_CONFLICT',ids:matches.map(r=>r.id)});throw Error('Publication verification requires exactly one tracker item for '+item.id);}}
  const unresolved=(await db.query("SELECT resource_id,state FROM pm_proposal.write_intents WHERE resource_id=ANY($1::uuid[]) AND state<>'resolved'",[[...items.map(item=>item.id),...relationEdges.map(relationId)]])).rows;
  if(unresolved.length)throw Error('Publication has unresolved write intents; reconcile before completion');
  if((await engine.project(db,plan.run.project)).content.bootstrap?.manifest)await require('../bootstrap/readiness.cjs').recordPublished(db,plan.run.project,plan,receipts,call);
  const board=await require('./story-board.cjs').ensure(call,plan.projectId,{storyType,statuses});
  await db.query('UPDATE pm_proposal.runs SET approval=$2 WHERE id=$1',[id,{...current.approval,publication:{state:'verified',deliveryRevision:plan.validation.revision,relations,board,verifiedAt:new Date().toISOString()}}]);
  return {state:'complete',receipts,deliveryRevision:plan.validation.revision,relations,board};
 }catch(error){if(receipts.length)return {state:'partial',receipts,error:error.message};throw error;}finally{await db.query('SELECT pg_advisory_unlock(hashtext($1))',[lockKey]);}
}
module.exports={client,collection,baseline,unchanged,ownedUnchanged,automaticParentScheduling,marker,preview,publish};
