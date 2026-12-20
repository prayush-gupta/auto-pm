const {outlineClient}=require('../planning-outline.cjs');
const {hash}=require('../planning-modes.cjs');
function client(featureId){return outlineClient({featureId});}
async function ensurePages(db,projectId,call=client(projectId)){
 await db.query('SELECT pg_advisory_xact_lock(hashtext($1))',['planning-records:'+projectId]);
 const p=(await db.query('SELECT content FROM pm_workspace.features WHERE id=$1 FOR UPDATE',[projectId])).rows[0];
 const collection=p?.content.outlineCollection;if(!collection?.id)throw Error('Project has no Outline collection');
 const tree=await call('collections.documents',{id:collection.id});
 const flatten=nodes=>nodes.flatMap(n=>[n,...flatten(n.children||[])]);const nodes=flatten(collection.rootId?tree.find(n=>n.id===collection.rootId)?.children??[]:tree);
 const parents=nodes.filter(n=>n.id===collection.groups?.pm||n.title==='Project Management');
 if(!parents.length&&p.content.bootstrap?.manifest){
  const outline=require('../planning-outline.cjs'),inventory=await outline.listCollectionDocuments(call,collection.id,collection.rootId);
  const id=await outline.ensureOutlinePath(call,collection.id,inventory,['Project Management']);
  parents.push({id,children:[]});
 }
 if(parents.length!==1)throw Error('Expected one Project Management section');const parent=parents[0];
 const records={};
 for(const title of ['Assumptions','Evidences']){
  const existing=(parent.children||[]).filter(n=>n.title===title);if(existing.length>1)throw Error('Ambiguous '+title+' pages');
  let page=existing[0]?await call('documents.info',{id:existing[0].id}):await call('documents.create',{collectionId:collection.id,parentDocumentId:parent.id,title,publish:true,text:'# '+title+'\n\n'+(title==='Assumptions'?'Approved planning assumptions and decisions. Each entry identifies its originating review.':'Source references supporting planning decisions. References are evidence pointers, not independently verified facts.')+'\n\nAuto-PM records approved decisions here without automatically restarting planning.'});
  if(page.collectionId!==collection.id||page.parentDocumentId!==parent.id)throw Error('Outline record page location mismatch');
  records[title.toLowerCase()]={id:page.id,url:page.url};
 }
 if(hash(p.content.planningRecords||{})!==hash(records))await db.query("UPDATE pm_workspace.features SET content=jsonb_set(content,'{planningRecords}',$2::jsonb),version=version+1,updated_at=now() WHERE id=$1",[projectId,JSON.stringify(records)]);
 return records;
}
function reviewMarker(run){return 'Planning review '+run.id+' · '+run.revision+(run.reviewKey?' · selection '+run.reviewKey:'');}
function entries(run,actor){
 const items=run.output.epics||run.output.stories,uncertainty=[...(run.output.uncertainty||[]),...items.flatMap(x=>x.uncertainty||[])];
 const unique=[...new Map(uncertainty.map(u=>[hash(u),u])).values()];
 const sectionMap=new Map(run.snapshot.sections.map(s=>[s.sectionId,s]));
 const references=[...new Set([...items.flatMap(i=>i.references.map(r=>r.sectionId)),...unique.flatMap(u=>u.references.map(r=>r.sectionId))])];
 const heading='\n\n## '+reviewMarker(run)+'\n\nApproved by: '+actor+'\n\n';
 return {assumptions:unique.length?heading+unique.map(u=>'- '+u.issue+'\n  - Affected items: '+u.affectedItems.join(', ')).join('\n'):null,
 evidences:references.length?heading+references.map(id=>{const section=sectionMap.get(id);return '- [Source document](/doc/'+section.sourceId+') · section '+id+' · source content hash '+section.revision;}).join('\n'):null};
}
async function recordApproval(db,run,actor,acceptUncertainty,call=client(run.project)){
 const pages=await ensurePages(db,run.project,call),text=entries(run,actor),marker=reviewMarker(run);
 for(const key of ['assumptions','evidences']){
  if(key==='assumptions'&&!acceptUncertainty||!text[key])continue;
  const page=await call('documents.info',{id:pages[key].id});
  if(!(page.text||'').includes(marker))await call('documents.update',{id:page.id,text:(page.text||'')+text[key],append:false,publish:true});
 }
 await db.query('INSERT INTO pm_workspace.events(project,actor,action,detail) VALUES($1,$2,$3,$4)',[run.project,actor,'Recorded approved planning context in Outline',{origin:'planning-approval',runId:run.id,revision:run.revision,pages,automaticReplan:false}]);
 return pages;
}
module.exports={ensurePages,entries,recordApproval};
