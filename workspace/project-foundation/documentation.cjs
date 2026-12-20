'use strict';
const {locked}=require('./authority.cjs');
const {digest,check}=require('./revision.cjs');
const {outlineClient,matchesRendition,listCollectionDocuments}=require('../planning-outline.cjs');
const {stableId}=require('../bootstrap/publication.cjs');

async function sync(options){
 const {id,body}=options;
 const call=options.outline||outlineClient({parentId:id});
 const reserved=await locked(options,async({db,row,state,grant,save})=>{
  grant('integrations.manage');
  check(row.version===body.version&&state.head&&state.documentation,'Reload the approved Foundation revision');
  const previous=state.outline;
  const collectionId=previous?.collectionId||body.collectionId;
  check(typeof collectionId==='string'&&collectionId&&(!body.collectionId||body.collectionId===collectionId),
   'Reconcile the original Outline collection');
  if(state.outlinePending)return state.outlinePending;
  const {rows:[event]}=await db.query(`SELECT event->'revision' AS revision FROM pm_workspace.foundation_events
   WHERE project_id=$1 AND event->'revision'->>'number'=$2`,[id,String(state.head)]);
  check(event?.revision?.approval?.actor&&event.revision.documentation===state.documentation,'Missing approved documentation history');
  const text='Auto-PM Project Foundation '+id+'\n\n'+state.documentation;
  const pending={id:stableId('foundation:'+id),title:'Project Foundation '+id,collectionId,
   head:state.head,hash:digest(text),text,previous:previous?.hash||null};
  if(!previous){
   const inventory=await listCollectionDocuments(call,collectionId);
   check(!inventory.some(doc=>doc.id===pending.id||doc.title===pending.title),'Reconcile existing Outline ownership before publication');
   // A prior document must never be adopted solely because its text matches.
   try{await call('documents.info',{id:pending.id});throw Error('Outline document already exists');}
   catch(error){if(error.status!==404)throw error;}
  }
  if(previous?.hash!==pending.hash){
   state.outlinePending=pending;
   await save('outline-reserved',{pending});
  }
  return pending;
 });
 return locked(options,async({state,grant,save,row})=>{
  grant('integrations.manage');
  const previous=state.outline;
  check(state.outlinePending?digest(state.outlinePending)===digest(reserved):previous?.hash===reserved.hash,'Reload Outline publication');
  const {id,title,collectionId,text}=reserved;
  const inventory=await listCollectionDocuments(call,collectionId);
  check(!inventory.some(d=>d.title===title&&d.id!==id),'Conflicting Outline document');
  const read=async()=>{
   const doc=await call('documents.info',{id});
   check(doc.id===id&&doc.collectionId===collectionId&&doc.title===title&&!doc.parentDocumentId&&
    !doc.archivedAt&&!doc.deletedAt&&doc.publishedAt,'Outline ownership mismatch');
   return doc;
  };
  let doc;
  try{doc=await read();}catch(error){if(error.status!==404||previous||inventory.some(d=>d.id===id))throw error;}
  if(!doc){
   await call('documents.create',{id,title,collectionId,text,publish:true});
  }else if(!matchesRendition(doc.text,text)){
   check(previous&&previous.hash===reserved.previous&&previous.id===id&&
    (doc.revision??doc.updatedAt)===previous.revision&&matchesRendition(doc.text,previous.text),
    'Outline content changed outside the approved revision');
   await call('documents.update',{id,text,publish:true});
  }
  doc=await read();
  check(matchesRendition(doc.text,text)&&(doc.revision??doc.updatedAt)!=null,'Outline read-back failed');
  if(!state.outlinePending){
   check(previous.revision===(doc.revision??doc.updatedAt),'Outline revision changed');
   return {version:row.version,receipt:previous};
  }
  state.outline={...reserved,revision:doc.revision??doc.updatedAt,url:doc.url};
  delete state.outlinePending;
  return save('outline-published',{receipt:state.outline});
 });
}
module.exports={sync};
