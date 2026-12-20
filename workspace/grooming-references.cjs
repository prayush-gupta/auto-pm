'use strict';
const {randomUUID}=require('node:crypto');
const {hash,transaction}=require('./planning-modes.cjs');
const {enqueue}=require('./planning-outbox.cjs');
const {collection}=require('./grooming-dependencies.cjs');
const {comment}=require('./grooming-packet.cjs');
async function queue(pool,project,packet){
 packet={manifest:packet.manifest,description:packet.description,notes:packet.notes};
 const manifest=packet.manifest,key='grooming-references:'+manifest.packetId;
 const db=await pool.connect();
 try{return await transaction(db,async()=>{
  const row=(await db.query(`INSERT INTO pm_planning.operations(id,project_id,kind,idempotency_key,request_hash,status,max_attempts,result_ref,finished_at)
   VALUES($1,$2,'grooming_references',$3,$4,'succeeded',1,$5,now()) ON CONFLICT(idempotency_key) DO NOTHING RETURNING id`,[randomUUID(),project,key,hash(packet),{packet,deliveries:{}}])).rows[0]||(await db.query('SELECT id,request_hash FROM pm_planning.operations WHERE idempotency_key=$1 AND project_id=$2',[key,project])).rows[0];
  if(!row||row.request_hash&&row.request_hash!==hash(packet))throw Error('Grooming reference packet identity conflicts');
  for(const destination of ['comment','archive'])await enqueue(db,{operationId:row.id,projectId:project,topic:'grooming_reference_'+destination,key:key+':'+destination,body:{packetId:manifest.packetId}});
  return {state:'pending',packetId:manifest.packetId,operationId:row.id};
 });}finally{db.release();}
}
async function nonblocking(pool,project,result){
 if(!result.evidence_packet&&!result.evidence_packet_id)return result;
 let packet=result.evidence_packet;
 try{packet??=await require('./grooming-packet.cjs').read(result.evidence_packet_id);if(!packet)throw Error('Retained source packet is temporarily unavailable');return {...result,reference_publication:await queue(pool,project,packet)};}
 catch(error){return {...result,reference_publication:{state:'pending',error:error.message,packetId:packet?.manifest.packetId||result.evidence_packet_id}};}
}
async function allowed(pool,project,manifest,story){if((story.description?.raw||'').includes('<!-- auto-pm:evidence-packet:'+manifest.packetId+' -->'))return true;if(!['Failed','Needs Clarification'].includes(story._links?.status?.title))return false;return !!(await pool.query("SELECT 1 FROM pm_planning.operations WHERE project_id=$1 AND kind='grooming_context_limit' AND result_ref->>'packetId'=$2 AND result_ref->>'storyId'=$3 LIMIT 1",[project,manifest.packetId,String(story.id)])).rows.length;}
async function deliver(pool,event,{tracker,outline,collectionId,rootId,outlinePublic=require('./public-origins.cjs')().outline||undefined}){
 const op=(await pool.query("SELECT * FROM pm_planning.operations WHERE id=$1 AND project_id=$2 AND kind='grooming_references'",[event.operation_id,event.project_id])).rows[0];
 const packet=op?.result_ref?.packet,manifest=packet?.manifest;
 if(!manifest||manifest.packetId!==event.body.packetId)throw Error('Reference delivery packet identity mismatch');
 const destination=event.topic.replace('grooming_reference_','');
 const receipt=async value=>{await pool.query("UPDATE pm_planning.operations SET result_ref=jsonb_set(result_ref,ARRAY['deliveries',$2],$3::jsonb) WHERE id=$1",[op.id,destination,value]);return value;};
 if(destination==='comment'||destination==='archive_link'){
  const story=await tracker('GET','/api/v3/work_packages/'+manifest.storyId);
  if(story.id!==manifest.storyId||story._links?.project?.href!==manifest.project)throw Error('Reference comment story ownership changed');
  if(['Idea','Clarified','Grooming','In Development','Ready for QA','In QA','Awaiting Final Approval'].includes(story._links?.status?.title))throw Object.assign(Error('Reference comment is pending until the current story operation finishes.'),{referencePending:true});
  const marker='Auto-PM source manifest: '+manifest.packetId+(destination==='archive_link'?':archive':'');
  const text=destination==='archive_link'?marker+'\n\nOutline evidence archive: '+op.result_ref.deliveries.archive.url:comment(manifest);
  const path='/api/v3/work_packages/'+manifest.storyId+'/activities';
  const find=async()=>{const matches=(await collection(tracker,path)).filter(a=>a.comment?.raw===text);if(matches.length>1)throw Error('Duplicate source manifest comments');return matches[0];};
  let saved=await find();
  if(!saved){try{await tracker('POST',path,{comment:{raw:text}});}catch(error){saved=await find();if(!saved)throw error;}saved=await find();}
  if(!saved?.id)throw Error('Source manifest comment readback did not verify');
  return receipt({id:saved.id,verified:true});
 }
 if(destination!=='archive')throw Error('Unsupported reference destination');
 if(!outline||!collectionId)throw Error('Outline archive binding unavailable; source comment delivery is independent');
 const marker='<!-- auto-pm:evidence-archive:'+manifest.packetId+' -->',title='Grooming evidence #'+manifest.storyId+' · '+manifest.packetId.slice(0,12);
 const text=[marker,comment(manifest),'## Full reviewed extraction',...packet.notes].join('\n\n');
 const publication=require('./planning-outline.cjs');
 const documents=await publication.listCollectionDocuments(outline,collectionId,rootId);
 const parentDocumentId=await publication.ensureOutlinePath(outline,collectionId,documents,['Development Plan','Grooming Evidence']);
 let doc=await publication.findGeneratedPage(outline,collectionId,title,marker,documents);
 if(!doc){try{doc=await outline('documents.create',{collectionId,parentDocumentId,title,text,publish:true});}catch(error){doc=await publication.findGeneratedPage(outline,collectionId,title,marker);if(!doc)throw error;}}
 doc=await outline('documents.info',{id:doc.id});
 if(doc.collectionId!==collectionId||!publication.matchesRendition(doc.text,text))throw Error('Evidence archive readback did not verify');
 const url=require('./public-origins.cjs').resource('outline',doc.url,{OUTLINE_PUBLIC_URL:outlinePublic}); if(!url)throw Error('Configure a trusted Outline public URL before linking references.');
 await receipt({id:doc.id,url,verified:true});
 await enqueue(pool,{operationId:op.id,projectId:event.project_id,topic:'grooming_reference_archive_link',key:'grooming-references:'+manifest.packetId+':archive-link',body:event.body});
 return {id:doc.id,url,verified:true};
}
async function recoverQueue(pool){
 const rows=(await pool.query("SELECT o.id,o.project_id,o.result_ref->'packet' AS packet FROM pm_planning.operations o WHERE o.kind='grooming_packet' AND o.result_ref->'packet'->>'complete'='true' AND NOT EXISTS(SELECT 1 FROM pm_planning.operations refs WHERE refs.project_id=o.project_id AND refs.kind='grooming_references' AND refs.idempotency_key='grooming-references:'||(o.result_ref->'packet'->'manifest'->>'packetId')) ORDER BY coalesce(o.result_ref->>'queueProbedAt',o.created_at::text) LIMIT 10")).rows;
 for(const row of rows){await pool.query("UPDATE pm_planning.operations SET result_ref=jsonb_set(result_ref,'{queueProbedAt}',to_jsonb(clock_timestamp()::text)) WHERE id=$1",[row.id]);const manifest=row.packet?.manifest;if(!manifest)continue;const tracker=require('./planning-v2/publication.cjs').client({featureId:row.project_id});const story=await tracker('GET','/api/v3/work_packages/'+manifest.storyId);if(story._links?.project?.href===manifest.project&&await allowed(pool,row.project_id,manifest,story))await queue(pool,row.project_id,row.packet);}
}
module.exports={queue,nonblocking,deliver,recoverQueue};
