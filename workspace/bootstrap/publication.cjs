'use strict';
const {createHash}=require('node:crypto');
const {outlineClient,ensureOutlinePath,listCollectionDocuments,matchesRendition}=require('../planning-outline.cjs');
const state=require('./state.cjs');
const stableId=value=>{const h=createHash('sha256').update(value).digest('hex');return h.slice(0,8)+'-'+h.slice(8,12)+'-4'+h.slice(13,16)+'-a'+h.slice(17,20)+'-'+h.slice(20,32);};
function matchesPage(title,actual,expected){
 if(matchesRendition(actual,expected))return true;
 if(title!=='Foundation Impact'||typeof actual!=='string')return false;
 // Outline separates headings and folds soft line breaks in prose. Preserve
 // paragraph boundaries, explicit breaks and the entire JSON evidence block.
 const fence=expected.indexOf('\n\n```json\n');
 if(fence<0)return false;
 const prose=expected.slice(0,fence);
 if(prose.includes('```'))return false;
 const rendered=prose.replace(/^(## .+)\n(?!\n)/gm,'$1\n\n')
  .replace(/(?<!  |\\|\n)\n(?!\n)/g,' ');
 return matchesRendition(actual,rendered+expected.slice(fence));
}
async function publish(pool,projectId,attemptId,call=outlineClient({featureId:projectId})){
 const db=await pool.connect();
 try{
  await db.query('SELECT pg_advisory_lock(hashtext($1))',['bootstrap-publication:'+projectId]);
  const candidate=await state.candidate(db,projectId,attemptId);if(candidate.error?.reset)throw Error('This Foundation stage was reset. Recreate it before publishing.');await state.fresh(db,projectId,attemptId);
  if(candidate.stage==='requirements'&&state.unresolved(candidate.artifacts.find(a=>a.logical_id==='requirements')?.content).length)throw Error('Answer the outstanding questions before publication');
  if(state.needsAnswerReview(candidate)||candidate.progress?.clarification&&candidate.status==='failed')throw Error('Review the current clarification answers before publication');
  const p=(await db.query('SELECT * FROM pm_workspace.features WHERE id=$1',[projectId])).rows[0];
  if(!p.content.outlineCollection?.id)throw Error('Select an Outline collection through existing project setup');
  const collectionId=p.content.outlineCollection.id,inventory=await listCollectionDocuments(call,collectionId,p.content.outlineCollection.rootId);
  const packageArtifact=candidate.artifacts.find(a=>a.logical_id==='foundation-documentation');
  const pages=packageArtifact?.content.pages||Object.fromEntries(candidate.artifacts.filter(a=>['requirements','development-plan'].includes(a.logical_id)).map(a=>[a.logical_id,'```json\n'+JSON.stringify(a.content,null,2)+'\n```']));
  if(!Object.keys(pages).length)throw Error('No stage documentation to publish');
  const parent=await ensureOutlinePath(call,collectionId,inventory,['Foundation','Baselines','Revision '+attemptId,'Candidate '+candidate.revision.slice(0,12)]);
  const receipts={};
  for(const [title,body] of Object.entries(pages)){
   const id=stableId(attemptId+':'+candidate.revision+':'+title),marker='Auto-PM Bootstrap: '+attemptId+' '+candidate.revision;
   const text=marker+'\n\n'+(candidate.artifacts.some(a=>a.logical_id==='architecture-pattern-recommendation')?(candidate.status==='approved'?'Approved architecture baseline.':'Proposed architecture baseline. Review and approve in auto-pm.')+'\n\n':'')+body;
   let doc;try{doc=await call('documents.info',{id});}catch(error){if(error.status!==404)throw error;}
   if(doc&&candidate.status==='approved'&&candidate.artifacts.some(a=>a.logical_id==='architecture-pattern-recommendation')&&matchesPage(title,doc.text,marker+'\n\nProposed architecture baseline. Review and approve in auto-pm.\n\n'+body))await call('documents.update',{id,text,publish:true});
   if(!doc){try{await call('documents.create',{id,collectionId,parentDocumentId:parent,title,publish:true,text,fullWidth:true});}catch(error){const recovered=await call('documents.info',{id}).catch(()=>null);if(!recovered)throw error;}}
   doc=await call('documents.info',{id});
   if(doc.id!==id||doc.title!==title||doc.archivedAt||doc.deletedAt||doc.collectionId!==collectionId||doc.parentDocumentId!==parent||!matchesPage(title,doc.text,text))throw Error('Outline publication read-back mismatch; preserve candidate and reconcile');
   receipts[title]={id,collectionId,parentDocumentId:parent,url:doc.url,revision:doc.revision??doc.updatedAt??null,hash:require('../planning-modes.cjs').hash(text)};
  }
  await require('../planning-modes.cjs').transaction(db,async()=>{
   await require('./ownership-context.cjs').getStore()?.beforeSave?.(db);
  await db.query("UPDATE pm_planning.bootstrap_attempts SET progress=progress||jsonb_build_object('publication',$2::jsonb,'publicationRevision',$3::text,'approvedPublicationRevision',$4::text) WHERE id=$1",[attemptId,JSON.stringify(receipts),candidate.revision,candidate.status==='approved'?candidate.revision:null]);
  });
  return receipts;
 }finally{await db.query('SELECT pg_advisory_unlock(hashtext($1))',['bootstrap-publication:'+projectId]).catch(()=>{});db.release();}
}
async function verifyDevelopmentPlan(db, featureId, plan, call=outlineClient({featureId:featureId})){
 const c=await state.candidate(db,featureId,plan.attempt_id);
 const receipt=c.progress?.publication?.['development-plan'];
 const title='development-plan';
 const id=stableId(c.id+':'+c.revision+':'+title);
 if(c.status!=='approved'||c.progress?.publicationRevision!==c.revision||receipt?.id!==id||
    !c.artifacts.some(a=>a.logical_id===title&&a.id===plan.id))throw Error('Publish the current approved development plan in Outline before Epic planning.');
 const {rows:[feature]}=await db.query('SELECT content FROM pm_workspace.features WHERE id=$1',[featureId]);
 const collectionId=feature?.content.outlineCollection?.id;
 if(!collectionId)throw Error('Select the Feature Outline collection before Epic planning.');
 const text='Auto-PM Bootstrap: '+c.id+' '+c.revision+'\n\n```json\n'+JSON.stringify(plan.content,null,2)+'\n```';
 const conflict=()=>Error('Development plan publication changed in Outline. Reconcile the external document before Epic planning.');
 if(receipt.hash!==require('../planning-modes.cjs').hash(text))throw conflict();
 let doc;
 try{doc=await call('documents.info',{id});}catch(error){if(error.status===404)throw conflict();throw error;}
 if(doc.id!==id||doc.title!==title||doc.collectionId!==collectionId||!doc.parentDocumentId||
    doc.archivedAt||doc.deletedAt||(doc.revision??doc.updatedAt??null)!==(receipt.revision??null)||!matchesRendition(doc.text,text))throw conflict();
 if(receipt.parentDocumentId){
  if(doc.parentDocumentId!==receipt.parentDocumentId||collectionId!==receipt.collectionId)throw conflict();
 }else{
  const inventory=await listCollectionDocuments(call,collectionId,feature.content.outlineCollection.rootId);
  let parent=inventory.rootId??null;
  for(const name of ['Foundation','Baselines','Revision '+c.id,'Candidate '+c.revision.slice(0,12)]){
   const matches=inventory.filter(item=>item.title===name&&(item.parentDocumentId??null)===parent);
   if(matches.length!==1)throw conflict();
   parent=matches[0].id;
  }
  if(doc.parentDocumentId!==parent)throw conflict();
 }
}
async function adrTitles(project,call=outlineClient({featureId:project.id})){
 const docs=await listCollectionDocuments(call,project.content.outlineCollection.id,project.content.outlineCollection.rootId);return docs.map(d=>d.title||'');
}
module.exports={publish,stableId,adrTitles,verifyDevelopmentPlan,matchesPage};
