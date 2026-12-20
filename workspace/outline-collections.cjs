const {hash}=require('./services.cjs');
const {outlineClient,listCollectionDocuments}=require('./planning-outline.cjs');
const {confirmed}=require('./outline-feature-text.cjs');

const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

async function makeProjectPagesFullWidth(project,call){
  const collectionId=project.content.outlineCollection?.id;
  if(!uuid.test(collectionId??''))throw Error('This project has no linked Outline collection.');
  call??=documentationClient(project.id);
  const documents=await listCollectionDocuments(call,collectionId,project.content.outlineCollection.rootId);
  const counts={updated:0,alreadyFullWidth:0,failed:0};
  for(const {id,fullWidth} of documents){
    if(fullWidth===true){
      counts.alreadyFullWidth++;
      continue;
    }
    try{
      const result=await call('documents.update',{id,fullWidth:true});
      if(result.id!==id||result.collectionId!==collectionId||result.fullWidth!==true)
        throw Error('Outline did not confirm the layout change.');
      counts.updated++;
    }catch{
      counts.failed++;
    }
  }
  return counts;
}

function documentationClient(featureId){
  return outlineClient({featureId});
}

async function createOnce(db,p,save,key,payload,lookup,create,verify){
  const pending=p.content.outlinePending??={};
  const fingerprint=hash(JSON.stringify(payload));
  if(pending[key]&&pending[key]!==fingerprint)throw Error('Outline request changed while awaiting confirmation.');
  let record=await lookup();
  if(!record){
    if(pending[key])throw Error('Outline write could not be confirmed. Check Outline and retry to recover the existing write.');
    pending[key]=fingerprint;
    await save(db,p,'outline','Reserved Outline write',{key});
    record=await create(payload);
  }
  const confirmed=await verify(record);
  delete pending[key];
  return confirmed;
}

async function ensureCollection(db,p,save,call){
  const existing=p.content.outlineCollection;
  if(existing?.id){
    if(existing.projectId&&!existing.rootId)await ensureRoot(db,p,save,call);
    return existing.id;
  }
  call??=documentationClient(p.id);
  const projectId=p.parent_project_id||p.projectId;
  let name=p.name;
  if(projectId){
    const {rows:[owner]}=await db.query('SELECT p.name FROM pm_workspace.projects p JOIN pm_workspace.features f ON f.parent_project_id=p.id WHERE p.id=$1 AND f.id=$2',[projectId,p.id]);
    if(!owner)throw Error('Outline project ownership could not be verified.');
    name=owner.name;
    await db.query('SELECT pg_advisory_xact_lock(hashtext($1))',['outline-project:'+projectId]);
  }
  const marker=projectId?'Auto-PM project '+projectId:'Auto-PM feature '+p.id;
  const payload={name:name.slice(0,160),description:marker,permission:null,sharing:false};
  const collection=await createOnce(db,p,save,'collection',payload,async()=>{
    const matches=[];
    for(let offset=0;offset<5000;){
      const {data,pagination}=await call('collections.list',{limit:100,offset});
      if(!Array.isArray(data)||pagination?.offset!==offset||pagination.limit!==100||
        data.length>100||data.some(row=>!uuid.test(row.id??'')))throw Error('Outline collection inventory is incomplete.');
      matches.push(...data.filter(row=>row.description?.trim()===marker));
      offset+=data.length;
      if(data.length<100){
        if(matches.length>1)throw Error('Multiple Outline collections match this Feature.');
        return matches[0];
      }
    }
    throw Error('Outline collection inventory exceeds the recovery limit.');
  },params=>call('collections.create',params),async record=>{
    if(!uuid.test(record.id??''))throw Error('Outline did not confirm the Feature collection.');
    const current=await call('collections.info',{id:record.id});
    if(current.id!==record.id||current.description?.trim()!==marker)throw Error('Outline collection ownership did not verify.');
    return current;
  });
  p.content.outlineCollection={id:collection.id};
  if(projectId){
    p.content.outlineCollection.projectId=projectId;
    await ensureRoot(db,p,save,call);
  }
  await save(db,p,'outline','Bound Feature collection',{id:collection.id});
  return collection.id;
}

async function ensureRoot(db,p,save,call){
  const root=await ensureFeaturePage(db,p,save,{key:'feature-root',title:p.name,body:'Feature documentation'},call);
  p.content.outlineCollection.rootId=root.id;
  await save(db,p,'outline','Bound feature document',{id:root.id});
}

async function ensureFeaturePage(db,p,save,{key,title,body,parentDocumentId=null},call){
  call??=documentationClient(p.id);
  const collectionId=key==='feature-root'?p.content.outlineCollection.id:await ensureCollection(db,p,save,call);
  const rootId=p.content.outlineCollection.rootId;
  parentDocumentId??=rootId??null;
  const marker='Auto-PM Feature publication: '+hash(JSON.stringify([p.id,key]));
  const payload={title,collectionId,...(parentDocumentId?{parentDocumentId}:{}),
    text:body+'\n\n'+marker,publish:true,fullWidth:true};
  const valid=page=>page.collectionId===collectionId&&(page.parentDocumentId??null)===parentDocumentId&&
    page.title===title&&page.publishedAt&&!page.deletedAt&&page.text?.split(/\r?\n/).includes(marker);
  return createOnce(db,p,save,'page:'+key,payload,async()=>{
    const matches=[];
    for(const candidate of await listCollectionDocuments(call,collectionId,rootId)){
      if(candidate.title!==title)continue;
      const page=await call('documents.info',{id:candidate.id});
      if(page.id!==candidate.id||page.collectionId!==collectionId)throw Error('Outline page identity changed during recovery.');
      if(page.text?.split(/\r?\n/).includes(marker))matches.push(page);
    }
    if(matches.length>1)throw Error('Multiple Outline pages match this Feature publication.');
    return matches[0];
  },params=>call('documents.create',params),async record=>{
    if(!uuid.test(record.id??''))throw Error('Outline did not confirm the Feature page.');
    const page=await call('documents.info',{id:record.id});
    if(page.id!==record.id||!valid(page)||!confirmed(page.text,payload.text))
      throw Error('Outline did not confirm the approved Feature page.');
    return page;
  });
}

async function ensureDocumentGroup(db,p,save,key,title,call){
  const groups=p.content.outlineCollection.groups??={};
  if(groups[key])return groups[key];
  const page=await ensureFeaturePage(db,p,save,{key:'group:'+key,title,body:'Approved Auto-PM documents of this type.'},call);
  groups[key]=page.id;
  await save(db,p,'outline','Created document group',{key,id:page.id});
  return page.id;
}

async function orderProjectCollections(db,call,exportingProjectId=null){
  const {rows}=await db.query(`SELECT content #>> '{outlineCollection,id}' AS id FROM pm_workspace.features
    WHERE content #>> '{outlineCollection,id}' IS NOT NULL
      AND parent_project_id=(SELECT parent_project_id FROM pm_workspace.features WHERE id=$1)
      AND (state NOT IN ('chat','creating') OR content ? 'finalized' OR content->'archived' = 'true'::jsonb)
    ORDER BY coalesce(content->'archived' = 'true'::jsonb,false),
      (id IS NOT DISTINCT FROM $1::uuid) DESC,updated_at DESC,id`,[exportingProjectId]);
  const projectIds=[...new Set(rows.map(row=>row.id).filter(id=>uuid.test(id??'')))];
  if(projectIds.length<2)return;
  const collections=new Map();
  for(let offset=0;;){
    const {data,pagination}=await call('collections.list',{limit:100,offset});
    if(!Array.isArray(data)||data.some(row=>!row.id||(projectIds.includes(row.id)&&typeof row.index!=='string')))
      throw Error('Outline did not return collection positions.');
    for(const row of data){
      if(typeof row.index==='string')collections.set(row.id,row.index);
    }
    offset+=data.length;
    if(!data.length||offset>=(pagination?.total??Infinity)||(!pagination?.total&&data.length<100))break;
  }
  const ids=projectIds.filter(id=>collections.has(id));
  const slots=ids.map(id=>collections.get(id)).sort();
  const occupied=new Map([...collections].map(([id,index])=>[index,id]));
  async function move(id,index){
    const result=await call('collections.move',{id,index});
    if(result.index!==index)throw Error('Outline did not confirm the intended collection position.');
    occupied.delete(collections.get(id));
    occupied.set(index,id);
    collections.set(id,index);
  }
  // Use a free index to exchange managed collection positions without displacing other collections.
  let spare='a01';
  while(occupied.has(spare))spare+='1';
  for(const [position,id] of ids.entries()){
    const slot=slots[position];
    const previous=collections.get(id);
    if(previous===slot)continue;
    const displaced=occupied.get(slot);
    await move(displaced,spare);
    await move(id,slot);
    await move(displaced,previous);
  }
}

module.exports={documentationClient,ensureFeaturePage,ensureCollection,ensureDocumentGroup,orderProjectCollections,makeProjectPagesFullWidth};
