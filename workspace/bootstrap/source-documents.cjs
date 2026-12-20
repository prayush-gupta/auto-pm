'use strict';
const {hash}=require('../planning-modes.cjs');
const {outlineClient,listCollectionDocuments}=require('../planning-outline.cjs');
const state=require('./state.cjs');
const client=featureId=>outlineClient({featureId});
// Read only the collection already bound to this project. Never search globally.
async function read(project,call=client(project.id),progress=async()=>{}){
 const collectionId=project.content.outlineCollection?.id;
 if(!collectionId)throw Error('Connect this project’s Outline collection before starting Foundation.');
 await progress('documents','Listing published project documentation');
 const inventory=await listCollectionDocuments(call,collectionId,project.content.outlineCollection.rootId),excluded=new Set();
 let checked=0;
 for(const d of inventory)if((d.title==='Baselines'&&inventory.some(parent=>parent.id===d.parentDocumentId&&parent.title==='Foundation'))||String(d.text||'').startsWith('Auto-PM Bootstrap: '))excluded.add(d.id);
 let changed=true;while(changed){changed=false;for(const d of inventory)if(excluded.has(d.parentDocumentId)&&!excluded.has(d.id)){excluded.add(d.id);changed=true;}}
 const documents=[];
 for(const entry of inventory){
  require('../project-control.cjs').check();
  if(excluded.has(entry.id))continue;
  await progress('documents','Reading document '+(++checked)+' of '+(inventory.length-excluded.size)+': '+entry.title,{documentsRead:checked-1,documentsTotal:inventory.length-excluded.size});
  const d=await call('documents.info',{id:entry.id});
  if(d.id!==entry.id||d.collectionId!==collectionId)throw Error('Outline source is outside the project collection.');
  if(d.archivedAt||d.deletedAt||!d.publishedAt||!String(d.text||'').trim()||String(d.text).startsWith('Auto-PM Bootstrap: '))continue;
  documents.push({id:d.id,title:d.title,text:d.text,revision:d.revision,updatedAt:d.updatedAt,hash:hash(d.text),url:d.url});
 }
 if(!documents.length)throw Error('No published project documentation found in the linked Outline collection. Publish the existing project documents, then retry.');
 return {collectionId,documents:documents.sort((a,b)=>a.id.localeCompare(b.id))};
}
async function snapshot(pool,project,attempt,ask,call){
 const progress=(phase,message,counts)=>require('./progress.cjs').report(pool,project,attempt,phase,message,counts);
 let saved=(await state.candidate(pool,project.id,attempt.id)).artifacts.find(a=>a.logical_id==='source-documentation');
 if(!saved)saved=await state.artifact(pool,project.id,attempt.id,'source-documentation',await read(project,call,progress));
 const documents=saved.content.documents;
 const sections=documents.map(({id,title,text})=>({sourceId:id,sourceIds:[id],title,text}));
 await progress('documents','Full source text saved for all '+documents.length+' documents',{documentsRead:documents.length,documentsTotal:documents.length});
 return {sourceArtifactId:saved.id,collectionId:saved.content.collectionId,documentCount:documents.length,sectionCount:sections.length,sections};
}
module.exports={read,snapshot};
