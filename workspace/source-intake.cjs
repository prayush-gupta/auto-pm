'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const {createHash} = require('node:crypto');
const {referenceUrl, containsCredential} = require('./guidance-reference.cjs');
const {uuid} = require('./intelligence/contracts.cjs');
const {hash:key} = require('./project-prompts/catalog.cjs');

const formats = /\.(md|txt|csv|json|yaml|yml|pdf|docx|xlsx|pptx)$/i;
const digest = value => createHash('sha256').update(value).digest('hex');
const kind = 'source_intake';
const filePrefix = 'uploads/intake/';
const error = (message, status = 400) => Object.assign(Error(message), {status});
const omission = 'Imports one document. Headings and lists in Markdown are preserved. Attachments, internal link remapping, and vendor-specific formatting are outside this import.';
const ensure = (condition, message, status) => { if (!condition) throw error(message, status); };
const sourceId = hash => [
 hash.slice(0,8),hash.slice(8,12),'5'+hash.slice(13,16),'8'+hash.slice(17,20),hash.slice(20,32)
].join('-');

const ownership = 'COALESCE(source_project_id,project_id)';
const storage = (scope,source) => source?.storageId ? {id:source.storageId,name:source.storageName} : scope;
const unpack = ({id,source,projectOwner}) => ({id,...source,...(projectOwner?{projectOwner}:{})});
async function records(db, ownerId, sourceId = null, {includingRetired=false}={}) {
 return (await db.query(`SELECT id, result_ref AS source, source_project_id AS "projectOwner" FROM pm_planning.operations
  WHERE ${ownership}=$1 AND kind=$2 AND ($3::uuid IS NULL OR id=$3)
   AND ($4 OR result_ref->>'retiredAt' IS NULL)
  ORDER BY created_at,id`, [ownerId,kind,sourceId,includingRetired])).rows.map(unpack);
}
const selectionKey = selection => selection.type==='document'?{...selection,url:undefined}:selection;
async function selected(db,ownerId,selection,requestKey) {
 const {rows:[row]}=await db.query(`SELECT id,result_ref,idempotency_key FROM pm_planning.operations
  WHERE ${ownership}=$1 AND kind=$2
   AND (idempotency_key=$3 OR (source_project_id IS NOT NULL AND
    ((result_ref->'selection')-(CASE WHEN $4::jsonb->>'type'='document' THEN 'url' ELSE '' END))=$4::jsonb))
  ORDER BY (idempotency_key=$3) DESC,created_at,id LIMIT 1`,[ownerId,kind,requestKey,selectionKey(selection)]);
 return row;
}

function parseUpload({name,content}) {
 ensure(typeof name === 'string' && name.length <= 180 && formats.test(name) &&
  !/[\\/:\x00-\x1f]/.test(name) && !containsCredential(name), 'Select a supported document with a safe filename.');
 ensure(typeof content === 'string' && content.length <= 6_666_668 && content.length % 4 === 0 &&
  /^[A-Za-z0-9+/]*={0,2}$/.test(content), 'Upload a supported document smaller than 5 MB.');
 const bytes = Buffer.from(content,'base64');
 ensure(bytes.length > 0 && bytes.length <= 5_000_000 && bytes.toString('base64') === content, 'Invalid or empty document upload.');
 return {name,bytes};
}

function operationResult(result) {
 ensure(result?.state === 'succeeded', result?.error?.message ||
  'The operation is pending confirmation. Retry using the same selection.', result?.state === 'unsupported' ? 422 : 409);
 return result;
}

function create({folder, bridge, connections, perform}) {
 async function get(project,id) {
  uuid(id);
  const [source] = await project.intakeRun('content.view',db => records(db,project.id,id));
  ensure(source,'Source unavailable in this Feature.',404);
  return source;
 }

 async function save(project, selection, material, action, existing, connection) {
  const identity = key([project.id,selectionKey(selection)]);
  const requestKey = kind+':'+identity;
  let obsolete;
  const saved=await project.intakeRun('documents.edit',async db => {
   await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[requestKey]);
   const row=existing?(await db.query(`SELECT id,result_ref,idempotency_key FROM pm_planning.operations
    WHERE ${ownership}=$1 AND id=$2 AND kind=$3 FOR UPDATE`,[project.id,existing.id,kind])).rows[0]:
    await selected(db,project.id,selection,requestKey);
   ensure(!row?.result_ref.retiredAt,'This source is retired.',409);
   const id = row?.id || sourceId(identity);
   ensure(!existing || id === existing.id,'Source selection changed.',409);
   if(!existing&&selection.type==='document'&&row?.result_ref.original){
    if(action!=='context'||row.result_ref.context)material=null;
    else material={name:row.result_ref.name,revision:row.result_ref.revision,note:row.result_ref.note,
     bytes:await fs.readFile(path.join(await folder(storage(project,row.result_ref)),'source-originals',row.result_ref.original))};
   }
   if(existing && row.result_ref.hash !== existing.hash) throw error('Source changed during refresh. Reload it and retry.',409);
   const source = {...row?.result_ref,selection:{...row?.result_ref.selection,...selection},name:material?.name || row?.result_ref.name || selection.url || connection?.repositoryId,
    context:row?.result_ref.context || action === 'context',
    status:connection ? 'connected' : material || row?.result_ref.original ? 'retained' : 'unprocessed',
    ...(connection?{connection}:{})};
   if (material) {
    if(material.note)source.note=material.note;
    const revision = digest(material.bytes);
    const base = await folder(storage(project,source));
    const ext = path.extname(material.name).toLowerCase();
    const filename = id+'-'+revision+ext;
    const directory = path.join(base,'source-originals');
    await fs.mkdir(directory,{recursive:true});
    const original = path.join(directory,filename);
    const retained=await fs.lstat(original).catch(e=>{if(e.code!=='ENOENT')throw e;});
    if(!retained){
     const temp=original+'.tmp';
     try {
      await fs.rm(temp,{force:true});
      await fs.writeFile(temp,material.bytes,{flag:'wx',mode:0o440});
      try { await fs.link(temp,original); } catch (e) { if (e.code !== 'EEXIST') throw e; }
     } finally { await fs.rm(temp,{force:true}); }
    }else ensure(retained.isFile()&&!retained.isSymbolicLink(),'Retained original location is invalid.',409);
    source.hash = revision;
    source.original = filename;
    source.revision = material.revision || revision;
    if (source.context) {
     const file = filePrefix+filename;
     const target = path.join(base,'documents',file);
     await fs.mkdir(path.dirname(target),{recursive:true});
     try { await fs.link(original,target); } catch (e) { if (e.code !== 'EEXIST') throw e; }
     if (source.file && source.file !== file)obsolete={base,file:source.file};
     source.indexed = source.file === file && source.indexed === true;
     if(source.file!==file)source.indexStatus='pending';
     source.file = file;
    }
   }
   await db.query(`INSERT INTO pm_planning.operations(id,project_id,kind,idempotency_key,request_hash,status,max_attempts,result_ref,finished_at,source_project_id)
    VALUES($1,$2,$3,$4,$5,'succeeded',1,$6,now(),$7)
    ON CONFLICT(idempotency_key) DO UPDATE SET result_ref=excluded.result_ref`,
    [id,project.isProject?null:project.id,kind,row?.idempotency_key||requestKey,identity,source,project.isProject?project.id:null]);
   return {id,...source};
  });
  if(obsolete)await project.intakeRun('documents.edit',async db=>{
   await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[requestKey]);
   const [current]=await records(db,project.id,saved.id);
   if(current&&current.file!==obsolete.file)await fs.rm(path.join(obsolete.base,'documents',obsolete.file),{force:true});
  });
  return saved;
 }

 async function capture(project,selection) {
  const available = await connections(project);
  const connection = available.find(c => c.connectionId === selection.connectionId && c.status === 'verified');
  ensure(connection,'Select a verified connection for this Feature.',422);
  if(connection.providerId.startsWith('design.')){
   const {data}=operationResult(await perform(project,selection.connectionId,'getSnapshot',{externalId:selection.externalId}));
   ensure(data?.mode==='live-read','A readable selected design is unavailable. Upload an export of the selected frame or page.',422);
   const {image,previewUrl,url,...snapshot}=data;
   return {name:'Selected design.json',bytes:Buffer.from(JSON.stringify(snapshot,null,2)),revision:data.revision,
    note:'Retained the selected design metadata. Preview imagery requires a supported export.'};
  }
  ensure(connection.providerId.startsWith('docs.'),'Select a verified document connection for this Feature.',422);
  ensure(!selection.url||!new URL(selection.url).hash,'Use the page URL without a section fragment, or upload an export of the selected section.',422);
  const {data} = operationResult(await perform(project,selection.connectionId,'getDocument',{externalId:selection.externalId}));
  ensure(data?.externalId && typeof data.content === 'string' && Buffer.byteLength(data.content) <= 5_000_000,
   'Export the selected page as Markdown and upload the export.',422);
  ensure(!data.partial && data.format!=='storage','This page requires a Markdown export before intake.',422);
  const title=String(data.title||'Document').replace(/[\\/:*?"<>|\x00-\x1f]/g,' ').trim().slice(0,170);
  return {name:(title&&!containsCredential(title)?title:'Document')+'.md',bytes:Buffer.from(data.content),revision:data.revision};
 }

 async function index(project,source) {
  if (!source.file || source.indexed) return source;
  let indexed=false,indexStatus,message;
  try {
   const result=await bridge('/scoped/index',{projectId:storage(project,source).id,inspectFile:source.file});
   indexed=result.indexed===true;
   indexStatus=indexed?'indexed':'unprocessed';
   if(!indexed)message='The indexer found no extractable content in this file.';
  } catch {
   indexStatus='retry';
   message='The original is retained. Indexing failed. Retry context indexing.';
  }
  await project.intakeRun('documents.edit',db=>db.query(`UPDATE pm_planning.operations
   SET result_ref=result_ref||$5::jsonb WHERE id=$1 AND ${ownership}=$2 AND kind=$3 AND result_ref->>'file'=$4
   AND result_ref->'indexed' IS DISTINCT FROM 'true'::jsonb`,[source.id,project.id,kind,source.file,{indexed,indexStatus}]));
  return {...source,indexed,indexStatus,message};
 }

 async function add(project,body) {
  await project.intakeRun('documents.edit',async () => {});
  if(body.folderBinding){
   const files=await require('./source-bindings.cjs').folderFiles(project.id,body.folderBinding,body.subfolder||'',formats,async()=>{});
   const retained=[];
   for(const file of files){
    const selection={type:'folder',binding:body.folderBinding,subfolder:body.subfolder||'',relative:file.relative};
    retained.push(await save(project,selection,file,body.context===true?'context':null));
   }
   const pending=retained.filter(source=>source.file&&!source.indexed);
   for(const source of pending.filter(s=>s.storageId))await index(project,source);
   const localPending=pending.filter(s=>!s.storageId);
   if(localPending.length){
    try{
     const result=await bridge('/scoped/index',{projectId:project.id,inspectFiles:localPending.map(source=>source.file)});
     await project.intakeRun('documents.edit',db=>db.query(`UPDATE pm_planning.operations
      SET result_ref=result_ref||'{"indexed":true,"indexStatus":"indexed"}'::jsonb
      WHERE ${ownership}=$1 AND kind=$2 AND result_ref->>'file'=ANY($3::text[])`,[project.id,kind,result.indexedFiles||[]]));
     return {message:retained.length+' documents retained. '+(result.indexedFiles||[]).length+' newly indexed.'};
    }catch{return {message:'Documents retained. Indexing failed. Retry from the source list.'};}
   }
   return {message:retained.length+' documents retained.'};
  }
  let selection, material;
  if (body.content !== undefined) {
   material = parseUpload(body);
   selection = {type:'upload',name:material.name,hash:digest(material.bytes)};
  } else {
   const url = body.url ? referenceUrl(body.url) : null;
   ensure(!body.url || url,'Use a reference URL without credentials.');
   if (body.connectionId) {
    uuid(body.connectionId);
    ensure(typeof body.externalId === 'string' && /^[\w.:-]{1,200}$/.test(body.externalId), 'Select the exact native document ID.');
    selection = {type:'document',connectionId:body.connectionId,externalId:body.externalId};
    if(url) selection.url=url;
    const identity=kind+':'+key([project.id,{...selection,url:undefined}]);
    const saved=await project.intakeRun('content.view',db=>selected(db,project.id,selection,identity));
    ensure(!saved?.result_ref.retiredAt,'This source is retired.',409);
    if(saved?.result_ref.original){
     const source={id:saved.id,...saved.result_ref};
     if(body.context!==true||source.context)return index(project,source);
     const bytes=await fs.readFile(path.join(await folder(storage(project,source)),'source-originals',source.original));
     material={bytes,name:source.name,revision:source.revision,note:source.note};
    }else material = await capture(project,selection);
   } else {
    ensure(url,'Upload a file or choose a reference.');
    selection = {type:'reference',url};
   }
  }
  const source = await save(project,selection,material,body.context === true ? 'context' : null);
  return index(project,source);
 }

 async function refresh(project,body) {
  const source = await get(project,body.sourceId);
  await project.intakeRun('documents.edit',async () => {});
  if (source.selection.type === 'document' && body.capture === true)
   return index(project,await save(project,source.selection,await capture(project,source.selection),null,source));
  return index(project,source);
 }

 async function repository(project,body,resolveRepository) {
  const config=await project.intakeRun('documents.edit',db=>resolveRepository(db,body));
  const {sha}=await require('./foundation-controller.cjs').runner('POST','repository-state',
   {repositoryId:config.repositoryId,branch:config.branch});
  ensure(/^[a-f0-9]{40}$/.test(sha),'Runner could not confirm the bound repository head.',409);
  const connection=await require('./source-bindings.cjs').repositorySnapshot({
   featureId:project.id,...config,bindingId:body.bindingId,subfolder:body.subfolder||'',base:await folder(project),head:sha
  });
  return save(project,{type:'repository',repositoryId:config.repositoryId,branch:config.branch,subfolder:connection.subfolder},
   null,null,null,connection);
 }

 async function documentContent(project,source,hash=source.hash) {
  ensure(source.original && /\.(md|txt)$/i.test(source.name),'Upload the selected document as Markdown or UTF-8 plain text to migrate it.',422);
  const file=source.id+'-'+hash+path.extname(source.original);
  const bytes=await fs.readFile(path.join(await folder(storage(project,source)),'source-originals',file));
  ensure(digest(bytes)===hash,'The saved rendition no longer matches its retained hash.',409);
  const content=bytes.toString('utf8');
  ensure(Buffer.byteLength(content)<=64000&&content.trim()&&Buffer.from(content).equals(bytes)&&
   !content.includes('\0')&&!content.split('\n').some(containsCredential),
   'Publication requires nonempty UTF-8 text under 64 KB without credentials.',422);
  return content;
 }

 async function saveMapping(project,sourceId,connectionId,update) {
  return project.intakeRun('artifacts.publish',async db=>{
   const {rows:[row]}=await db.query(`SELECT result_ref FROM pm_planning.operations
    WHERE id=$1 AND ${ownership}=$2 AND kind=$3 AND result_ref->>'retiredAt' IS NULL FOR UPDATE`,[sourceId,project.id,kind]);
   ensure(row,'Source unavailable in this Feature.',404);
   const prior=row.result_ref.migrations?.[connectionId];
   const mapping=update(prior);
   await db.query(`UPDATE pm_planning.operations
    SET result_ref=jsonb_set(result_ref,'{migrations}',coalesce(result_ref->'migrations','{}'::jsonb)||$4::jsonb,true)
    WHERE id=$1 AND ${ownership}=$2 AND kind=$3`,[sourceId,project.id,kind,{[connectionId]:mapping}]);
   return mapping;
  });
 }

 async function migration(project,body,publish = false) {
  const source=await get(project,body.sourceId);
  const destination=(await connections(project)).find(c=>c.connectionId===body.connectionId);
  ensure(destination?.providerId==='docs.outline'&&destination.status==='verified','Select a verified Outline destination for this Feature.',422);
  const connectionId=destination.connectionId;
  const previous=source.migrations?.[connectionId];
  const target={label:destination.label,collection:destination.resources.collection,parent:destination.resources.root||null};
  const targetKey=key([destination.baseUrl,destination.resources]);
  ensure(!previous||previous.targetKey===targetKey,'The destination binding changed. Reconnect the original destination to recover this operation.',409);
  const updating=Boolean(body.workingSourceId);
  if(updating)ensure(previous?.connected&&previous.externalId&&previous.revision,'Keep the imported document connected before publishing updates.',422);
  const working=updating?await get(project,body.workingSourceId):source;
  if(publish&&updating&&previous.lastPublication?.confirmation===body.confirmation&&previous.lastPublication.workingId===working.id)
   return {mapping:previous,omissions:omission};
  const previousAttempt=updating?previous.pendingUpdate:previous;
  const proposedHash=previousAttempt?.sourceHash||working.hash;
  if(updating&&previousAttempt)ensure(previousAttempt.workingId===working.id,'Retry the pending publication with the same working document.',409);
  const alreadyImported=!updating&&Boolean(previous?.externalId);
  const content=alreadyImported?null:await documentContent(project,working,proposedHash);
  const connect=body.connect===true;
  const title=working.name.replace(/\.(md|txt)$/i,'');
  const confirmation=key([source.id,working.id,proposedHash,connectionId,targetKey,updating?previous.revision:null,connect]);
  if(!publish)return {title,target,confirmation,omissions:omission,...(previous?.externalId?{externalId:previous.externalId}:{})};
  ensure(body.confirmation===confirmation,'The source or destination changed. Review the publication again.',409);
  if(!updating&&previous?.externalId){
   const mapping=connect?await saveMapping(project,source.id,connectionId,prior=>({...prior,connected:true})):previous;
   return {mapping,omissions:omission};
  }
  const requestKey='source-migration:'+key(updating?
   [source.id,connectionId,previous.revision,working.id,proposedHash]:[source.id,connectionId]);
  const progress={connectionId,targetKey,sourceHash:proposedHash,requestKey,workingId:working.id,title,state:'pending'};
  const reserved=await saveMapping(project,source.id,connectionId,prior=>{
   if(updating){
    ensure(prior?.revision===previous.revision&&(!prior.pendingUpdate||prior.pendingUpdate.requestKey===requestKey),
     'Another publication changed the destination. Review it again.',409);
    return {...prior,pendingUpdate:prior.pendingUpdate||progress};
   }
   ensure(!prior||(prior.sourceHash===proposedHash&&prior.targetKey===targetKey),'Another import reserved a different rendition.',409);
   return prior||{...progress,connected:connect};
  });
  if(!updating&&reserved.externalId)return {mapping:reserved,omissions:omission};
  const input=updating?{externalId:previous.externalId,expectedRevision:previous.revision,content}:{title:reserved.title,content};
  const result=operationResult(await perform(project,connectionId,updating?'updateDocument':'createDocument',input,{requestKey}));
  ensure(result.receipt?.externalId,'Outline did not confirm the destination document.',409);
  const mapping=await saveMapping(project,source.id,connectionId,prior=>{
   if(updating&&prior.pendingUpdate?.requestKey!==requestKey)return prior;
   const {pendingUpdate,...retained}=prior;
   return {...retained,sourceHash:proposedHash,requestKey,...result.receipt,state:'succeeded',
    ...(updating?{lastPublication:{confirmation,workingId:working.id}}:{connected:retained.connected||connect})};
  });
  return {mapping,omissions:omission};
 }

 async function retire(project,id) {
  uuid(id);
  return project.intakeRun('documents.edit',async db=>{
   const {rowCount}=await db.query(`UPDATE pm_planning.operations
    SET result_ref=result_ref||jsonb_build_object('retiredAt',COALESCE(result_ref->>'retiredAt',now()::text))
    WHERE ${ownership}=$1 AND id=$2 AND kind=$3`,[project.id,id,kind]);
   ensure(rowCount,'Source unavailable in this scope.',404);
   return {retired:true};
  });
 }

 return {add,refresh,migration,repository,get,retire,list:project=>project.intakeRun('content.view',db=>records(db,project.id,null,{includingRetired:true}))};
}

module.exports = {create,records,storage,kind,filePrefix,formats};
