const {fetch}=require('./http-client.cjs');
const {createHash,randomUUID}=require('node:crypto');
const {transaction,lockProjectMode,assertMode}=require('./planning-modes.cjs');
const {publicationDue,renderStoryPlan}=require('./story-plan-publication.cjs');
const {readPlan}=require('./planning-slice.cjs');

const digest=text=>createHash('sha256').update(text).digest('hex');
// Outline serializes generated list paragraphs and table separators differently.
function rendition(text){
  const lines=text.replace(/\r\n/g,'\n').replace(/\n+$/,'').split('\n');
  let pending=false;
  let created=false;
  let fenced=false;
  const result=[];
  for(let i=0;i<lines.length;i++){
    const line=lines[i];
    if(/^\s*```/.test(line)){fenced=!fenced;result.push(line);continue;}
    if(fenced){result.push(line);continue;}
    if(!line.trim()&&result.at(-1)==='')continue;
    if(/^## /.test(line)){
      pending=line==='## Pending and blocked';
      created=line==='## Created stories';
    }
    const storyRow=created&&/^\| *(\d+-S\d+) *\| *(\d+) *\|((?:\\.|[^|\\])*)\|((?:\\.|[^|\\])*)\|$/.exec(line);
    if(pending&&/^[-*] \d+-S\d+ · /.test(line)){
      let entry='* '+line.slice(2);
      while(/^ {2}\S/.test(lines[i+1]??''))entry+=' '+lines[++i].slice(2);
      result.push(entry);
      if(lines[i+1]===''&&/^[-*] \d+-S\d+ · /.test(lines[i+2]??''))i++;
    }else if(result.at(-1)==='| Story | Work package | Title | Status |'&&/^\|(?: *-{3,} *\|){4}$/.test(line)){
      result.push('|---|---|---|---|');
    }else if(storyRow){
      result.push('| '+storyRow.slice(1).map(cell=>cell.replace(/^ +| +$/g,'')).join(' | ')+' |');
    }else result.push(line.replace(/^(\s*)[-*] /,'$1* '));
  }
  return result.join('\n');
}
const matchesRendition=(text,expected)=>typeof text==='string'&&typeof expected==='string'&&rendition(text)===rendition(expected);
function containsRendition(text,fragment){
 if(typeof text!=='string'||typeof fragment!=='string')return false;
 // Literal decisions in fenced blocks already preserve the approved text.
 // Normalizing the fragment alone can remove blank lines before numbered items.
 if(text.includes(fragment))return true;
 const normalize=value=>{
  const lines=value.replace(/\r\n?/g,'\n').split('\n'),out=[];let fence=false;
  for(let i=0;i<lines.length;i++){
   if(/^\s*```/.test(lines[i]))fence=!fence;
   if(!fence&&!lines[i].trim()){
    let next=i+1;while(next<lines.length&&!lines[next].trim())next++;
    if(out.at(-1)===''||/^\s*\d+[.)]\s/.test(lines[next]||''))continue;
   }
   out.push(lines[i]);
  }return out.join('\n').trim();
 };
 return normalize(text).includes(normalize(fragment));
}

function outlineClient(scope={}){
  if(scope.token||scope.endpoint)return boundClient(scope);
  return (action,body)=>require('./project-tracker.cjs').withService(scope,'docs.outline',
    binding=>boundClient({...binding,fetcher:scope.fetcher,managed:true})(action,body));
}

function localOrigin(endpoint,token,managed){
  if(!endpoint||!token)throw Error('Configure the local Outline planning binding');
  const url=new URL(endpoint);
  if(managed)return new URL(require('./integrations/core/transport.cjs').baseUrl('docs.outline',endpoint));
  if(!['http:','https:'].includes(url.protocol)||!['localhost','127.0.0.1','[::1]','outline','host.docker.internal'].includes(url.hostname)||
     url.username||url.password||url.pathname!=='/'||url.search||url.hash)throw Error('Outline planning requires a bound local service');
  return url;
}

function boundClient({endpoint,token,fetcher=fetch,managed=false}){
  const url=localOrigin(endpoint,token,managed);
  return async(action,body)=>require('./live-desk-systems.cjs').run({system:'outline',label:action==='documents.update'?'Publishing decision to Outline':action==='documents.create'?'Creating Outline document':action==='documents.info'?'Reading source documentation':'Updating Outline workspace'},async()=>{
    if(action==='files.create'){
      // Local storage only. Never send the service credential to an upload URL.
      if(!(body instanceof FormData))throw Error('Outline upload requires multipart form data.');
      const response=await fetcher(new URL('api/files.create',url),{method:'POST',redirect:'error',
        headers:{Authorization:'Bearer '+token},body});
      if(!response.ok)throw Object.assign(Error('Outline file upload failed with HTTP '+response.status),{status:response.status});
      await response.body?.cancel();
      return;
    }
    if(!['attachments.create','comments.info','comments.create','revisions.list','revisions.info','documents.info','documents.update','documents.list','documents.create','documents.move','collections.info','collections.list','collections.create','collections.documents','collections.move','collections.update'].includes(action))throw Error('Unsupported Outline planning action');
    const response=await fetcher(new URL('api/'+action,url),{method:'POST',redirect:'error',
      headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify(body)});
    if(!response.ok)throw Object.assign(Error('Outline '+action+' failed with HTTP '+response.status),{status:response.status});
    const envelope=await response.json();
    if(action==='documents.move')return envelope;
    if(action.endsWith('.list'))return envelope;
    const {data}=envelope;
    if(!data)throw Error('Outline response is missing its record');
    return data;
  });
}

function outlineDocumentId(url){
  const slug=new URL(url).pathname.split('/').at(-1);
  if(!slug||!/^[\w-]+$/.test(slug))throw Error('An Outline source document ID is required');
  return /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(slug)?slug:
    slug.match(/(?:^|-)([A-Za-z0-9]{10})$/)?.[1]||slug;
}

async function linkedDevelopmentPlan(call,{planId,collectionId,sourceUrl,planUrl,initiativeKey,sourceId}){
  if(!planId||!collectionId||!sourceUrl||!planUrl||typeof initiativeKey!=='string'||!/^[A-Za-z0-9_-]{1,100}$/.test(initiativeKey))
    throw Error('An initiative and reciprocal development-plan link are required');
  const planAddress=new URL(planUrl),sourceAddress=new URL(sourceUrl);
  if(!['http:','https:'].includes(planAddress.protocol)||planAddress.origin!==sourceAddress.origin||
    planAddress.username||planAddress.password||sourceAddress.username||sourceAddress.password)
    throw Error('Development plan and source must use the same trusted Outline instance');
  const collection=await call('collections.info',{id:collectionId});
  if(collection.id!==collectionId)throw Error('Development plan collection binding changed');
  if(collection.name!=='Development Plans'){
    const source=await call('documents.info',{id:sourceId||outlineDocumentId(sourceUrl)});
    if(source.collectionId!==collectionId)throw Error('The development plan must be in the approved source collection');
  }
  const doc=await call('documents.info',{id:planId});
  const link=String(doc.url||'');
  const relative=new URL(planUrl).pathname;
  if(doc.id!==planId||doc.collectionId!==collectionId||(link!==planUrl&&link!==relative)||
    !doc.updatedAt||typeof doc.text!=='string'||!doc.text.split(/\r?\n/).some(line=>line.trim()==='Initiative: '+initiativeKey)||
    !(doc.text.match(/https?:\/\/[^\s<>()]+/g)||[]).includes(sourceUrl)||doc.text.includes('auto-pm-publication:'))
    throw Error('Development plan ownership, reciprocal source link or revision did not verify');
  return {id:doc.id,revision:String(doc.updatedAt),text:doc.text,url:planUrl,hash:digest(doc.text)};
}

async function listCollectionDocuments(call,collectionId,rootId){
  const documents=[];
  const seen=new Set();
  const limit=50;
  let total;
  for(let offset=0;offset<5000;offset+=limit){
    const page=await call('documents.list',{collectionId,offset,limit});
    const pagination=page.pagination;
    if(!Array.isArray(page.data)||pagination?.offset!==offset||pagination?.limit!==limit||
       !Number.isSafeInteger(pagination.total)||pagination.total<offset)
      throw Error('Outline returned an incomplete collection inventory');
    total??=pagination.total;
    if(total>5000||total!==pagination.total||page.data.length!==Math.min(limit,total-offset))
      throw Error('Outline page changed during inventory');
    for(const candidate of page.data){
      if(!candidate?.id||candidate.collectionId!==collectionId||seen.has(candidate.id))
        throw Error('Outline page changed during inventory');
      seen.add(candidate.id);
      documents.push(candidate);
    }
    if(seen.size===total)return featureDocuments(documents,rootId);
    // Outline emits nextPath even on its terminal page. Preserve the scoped body.
    const next=pagination.nextPath;
    if(typeof next!=='string'||!/^\/api\/documents\.list\?[^#]+$/.test(next))
      throw Error('Outline returned an incomplete collection inventory');
    const query=new URLSearchParams(next.split('?')[1]);
    if(query.size!==2||query.get('limit')!==String(limit)||query.get('offset')!==String(offset+limit))
      throw Error('Outline returned an invalid collection continuation');
  }
  throw Error('Outline collection inventory exceeds the reviewed limit');
}

function featureDocuments(documents,rootId){
  if(!rootId)return documents;
  if(!documents.some(d=>d.id===rootId&&!d.parentDocumentId))throw Error('Missing Outline feature root');
  const ids=new Set([rootId]);
  let size;
  do{
    size=ids.size;
    for(const d of documents)if(ids.has(d.parentDocumentId))ids.add(d.id);
  }while(ids.size!==size);
  const scoped=documents.filter(d=>d.id!==rootId&&ids.has(d.id));
  Object.defineProperty(scoped,'rootId',{value:rootId});
  return scoped;
}

function sourceScope(documents,id){
  const byId=new Map(documents.map(d=>[d.id,d]));
  let doc=byId.get(id);
  const seen=new Set();
  while(doc?.parentDocumentId){
    if(seen.has(doc.id))throw Error('Circular Outline hierarchy');
    seen.add(doc.id);
    doc=byId.get(doc.parentDocumentId);
  }
  return doc?.text?.startsWith('Feature documentation\n\nAuto-PM Feature publication: ')?doc.id:null;
}

async function findGeneratedPage(call,collectionId,title,marker,documents){
  const candidates=[];
  for(const candidate of documents??await listCollectionDocuments(call,collectionId)){
    if(candidate.title!==title)continue;
    const doc=await call('documents.info',{id:candidate.id});
    if(doc.id===candidate.id&&doc.title===title&&doc.collectionId===collectionId&&String(doc.text).split(/\r?\n/).includes(marker))candidates.push(doc);
    else throw Error('An Outline document collides with the story plan title');
  }
  if(candidates.length>1)throw Error('Multiple Outline pages match this Epic');
  return candidates[0];
}

function developmentPlanCategories(source){
  const parts=source.categoryKey?.replace(/\.json$/i,'').split('/');
  if(parts?.[0]==='technical'&&parts[1]==='lld')parts.splice(3);
  if(!parts)return (source.title||'Approved documents').split(/\s+(?:·|-|→)\s+/).map(part=>part.trim()).filter(Boolean);
  const acronyms={api:'API',hld:'HLD',lld:'LLD',pm:'PM',qa:'QA',ui:'UI',ux:'UX',rag:'RAG'};
  return parts.map(part=>part.split(/[-_\s]+/).map(word=>acronyms[word]||word.charAt(0).toUpperCase()+word.slice(1)).join(' '));
}

async function ensureOutlinePath(call,collectionId,documents,titles){
  let parentDocumentId=documents.rootId??null;
  for(const title of titles){
    const matches=documents.filter(doc=>doc.title===title&&(doc.parentDocumentId??null)===parentDocumentId);
    if(matches.length>1)throw Error('Multiple Outline sections are named '+title+' under the same parent');
    let parent=matches[0];
    if(!parent){
      try{
        parent=await call('documents.create',{title,collectionId,...(parentDocumentId?{parentDocumentId}:{}),publish:true,text:''});
      }catch(error){
        const recovered=(await listCollectionDocuments(call,collectionId))
          .filter(doc=>doc.title===title&&(doc.parentDocumentId??null)===parentDocumentId);
        if(recovered.length!==1)throw error;
        parent=recovered[0];
      }
    }
    if(!parent.id||parent.collectionId!==collectionId||(parent.parentDocumentId??null)!==parentDocumentId)
      throw Error('Outline did not confirm the document section '+title);
    if(!matches.length)documents.push(parent);
    parentDocumentId=parent.id;
  }
  return parentDocumentId;
}

function ensureDevelopmentPlanParent(call,collectionId,documents,categories){
  return ensureOutlinePath(call,collectionId,documents,['Development Plan',...categories]);
}

async function moveClarification(call,doc,parentDocumentId){
  if(doc.parentDocumentId===parentDocumentId)return doc;
  await call('documents.move',{id:doc.id,parentDocumentId});
  const moved=await call('documents.info',{id:doc.id});
  if(moved.id!==doc.id||moved.collectionId!==doc.collectionId||
    moved.parentDocumentId!==parentDocumentId||moved.url!==doc.url)
    throw Error('Outline did not confirm the Epic Clarification move');
  return moved;
}

async function organizeEpicClarifications(call,sources){
  const origin=process.env.OUTLINE_PLANNING_URL||process.env.OUTLINE_URL||require('./public-origins.cjs')().outline||'https://unconfigured.invalid';
  const collections=new Map();
  let movedCount=0;
  for(const source of sources){
    const doc=await call('documents.info',{id:source.id});
    if(doc.id!==source.id||!doc.collectionId)throw Error('Outline did not confirm the clarification source collection');
    if(!collections.has(doc.collectionId))collections.set(doc.collectionId,new Map());
    collections.get(doc.collectionId).set(new URL(source.url,origin).pathname,source);
  }
  for(const [collectionId,sourceByPath] of collections){
    const inventory=await listCollectionDocuments(call,collectionId);
    const roots=new Set([...sourceByPath.values()].map(s=>sourceScope(inventory,s.id)));
    if(roots.size!==1)throw Error('Select sources from one Outline feature.');
    const documents=featureDocuments(inventory,[...roots][0]);
    await ensureDevelopmentPlanParent(call,collectionId,documents,['Epic Clarifications']);
    for(const candidate of documents.slice()){
      const suffix=/^Epic clarification .+ · ([a-f0-9]{12})$/.exec(candidate.title)?.[1];
      if(!suffix)continue;
      const doc=await call('documents.info',{id:candidate.id});
      if(doc.id!==candidate.id||doc.title!==candidate.title||doc.collectionId!==collectionId)
        throw Error('Outline clarification changed during lookup');
      const [initiative,sourceLink,marker]=String(doc.text).split(/\r?\n/).map(line=>line.trim()).filter(Boolean);
      if(!/^Initiative: [\w-]{1,100}$/.test(initiative)||!/^https?:\/\/[^\s]+$/.test(sourceLink)||!URL.canParse(sourceLink)||
        !new RegExp('^auto-pm-development-plan:'+suffix+'[a-f0-9]{52}$').test(marker))continue;
      const source=sourceByPath.get(new URL(sourceLink).pathname);
      if(!source)continue;
      const parent=await ensureDevelopmentPlanParent(call,collectionId,documents,
        ['Epic Clarifications',...developmentPlanCategories(source)]);
      if(doc.parentDocumentId!==parent){
        await moveClarification(call,doc,parent);
        movedCount++;
      }
    }
  }
  return movedCount;
}

async function writeEpicDocument(call,{projectId,source,item,kind,version,text}){
  const origin=new URL(process.env.OUTLINE_PLANNING_URL||process.env.OUTLINE_URL||require('./public-origins.cjs')().outline||'https://unconfigured.invalid');
  const sourceUrl=new URL(source.url,origin);
  if(sourceUrl.origin!==origin.origin&&sourceUrl.origin!==require('./public-origins.cjs')().outline&&sourceUrl.hostname!==origin.hostname&&
    !['localhost','127.0.0.1','outline','host.docker.internal'].includes(sourceUrl.hostname))
    throw Error('Approved source is outside local Outline');
  const sourceDocument=await call('documents.info',{id:source.id});
  if(sourceDocument.id!==source.id||!sourceDocument.collectionId)
    throw Error('Outline did not confirm the approved source collection');
  const collection=await call('collections.info',{id:sourceDocument.collectionId});
  if(collection.id!==sourceDocument.collectionId)throw Error('Outline did not confirm the approved source collection');
  const identity=digest(JSON.stringify([projectId,source.id,item.key,kind,version]));
  const marker='auto-pm-development-plan:'+identity;
  const epicTitle=item.title.replace(/\s+/g,' ').trim().slice(0,180);
  const isPlan=kind==='Development plan';
  const title=isPlan?epicTitle:kind+' '+epicTitle.slice(0,100)+' · '+identity.slice(0,12);
  let doc,parentDocumentId;
  if(isPlan){
    const inventory=await listCollectionDocuments(call,collection.id);
    const documents=featureDocuments(inventory,sourceScope(inventory,source.id));
    parentDocumentId=await ensureDevelopmentPlanParent(call,collection.id,documents,developmentPlanCategories(source));
    for(const candidate of documents){
      if(candidate.title!==title||candidate.parentDocumentId!==parentDocumentId)continue;
      const page=await call('documents.info',{id:candidate.id});
      if(page.id!==candidate.id||page.collectionId!==collection.id||page.parentDocumentId!==parentDocumentId)
        throw Error('Outline development plan placement changed during lookup');
      if(!String(page.text).split(/\r?\n/).includes(marker))continue;
      if(doc)throw Error('Multiple Outline pages match this development plan revision');
      doc=page;
    }
  }else{
    const inventory=await listCollectionDocuments(call,collection.id);
    const documents=featureDocuments(inventory,sourceScope(inventory,source.id));
    doc=await findGeneratedPage(call,collection.id,title,marker,documents);
    parentDocumentId=await ensureDevelopmentPlanParent(call,collection.id,documents,
      ['Epic Clarifications',...developmentPlanCategories(source)]);
    if(doc)doc=await moveClarification(call,doc,parentDocumentId);
  }
  if(!doc){
    doc=await call('documents.create',{title,collectionId:collection.id,...(parentDocumentId?{parentDocumentId}:{}),publish:true,
      text:['Initiative: '+item.key,sourceUrl.href,marker,text].join('\n\n')});
  }
  if(parentDocumentId&&doc.parentDocumentId!==parentDocumentId)
    throw Error('Outline did not place the development plan under its category');
  const planUrl=new URL(doc.url,sourceUrl).href;
  const plan=await linkedDevelopmentPlan(call,{planId:doc.id,collectionId:collection.id,
    sourceUrl:sourceUrl.href,planUrl,initiativeKey:item.key,sourceId:source.id});
  return {...plan,sourceUrl:source.url,canonicalSourceUrl:sourceUrl.href,collectionId:collection.id,
    projectId,initiativeKey:item.key,generated:true};
}

async function bindGeneratedPage(db,scope,planId,epoch,collectionId,marker,desired,hash,call){
  const title='Story plan '+scope.epicId;
  const existing=await db.query('SELECT outline_doc_id,collection_id FROM pm_planning.publications WHERE epic_id=$1',[scope.epicId]);
  if(existing.rows[0]?.outline_doc_id&&existing.rows[0].collection_id===collectionId)return {id:existing.rows[0].outline_doc_id};
  const found=await findGeneratedPage(call,collectionId,title,marker);
  const claim=await transaction(db,async()=>{
    assertMode(await lockProjectMode(db,scope.projectId),'incremental',epoch);
    const {rowCount}=await db.query(`SELECT id FROM pm_planning.story_plans
      WHERE id=$1 AND epic_id=$2 AND project_id=$3 AND status<>'superseded'`,[planId,scope.epicId,scope.projectId]);
    if(!rowCount)throw Error('Plan changed before publication');

    await db.query(`INSERT INTO pm_planning.publications(id,project_id,epic_id,collection_id,desired_markdown,desired_hash)
      VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (epic_id) DO NOTHING`,[randomUUID(),scope.projectId,scope.epicId,collectionId,desired,hash]);
    const {rows:[row]}=await db.query('SELECT * FROM pm_planning.publications WHERE epic_id=$1 FOR UPDATE',[scope.epicId]);
    if(row.collection_id!==collectionId)throw Error('Publication already has another collection binding');
    if(row.outline_doc_id)return {id:row.outline_doc_id};
    if(row.owner_token&&new Date(row.lease_until)>new Date())return {state:'busy'};
    if(!found&&row.create_started_at)return {state:'reconciliation_required'};
    const expected=found?row.desired_markdown:desired;
    if(found&&!matchesRendition(found.text,expected))return {state:'reconciliation_required'};
    const token=randomUUID();
    await db.query(`UPDATE pm_planning.publications SET owner_token=$2,lease_until=${require("./timeout-policy.cjs").sqlExpiry("workspace.planning-outline.lease.1","now()")},
      create_started_at=coalesce(create_started_at,now()),in_flight_hash=$3,
      desired_markdown=$4,desired_hash=$3 WHERE id=$1`,[row.id,token,digest(expected),expected]);
    return {rowId:row.id,token,expected};
  });
  if(!claim.token)return claim;
  const doc=found??await call('documents.create',{title,collectionId,text:desired,publish:true});
  if(!doc.id||doc.collectionId!==collectionId||!String(doc.text).split(/\r?\n/).includes(marker))
    throw Error('Outline did not confirm the generated document identity');
  if(!matchesRendition(doc.text,claim.expected))return {state:'reconciliation_required'};
  const written=digest(claim.expected);
  const changed=await db.query(`UPDATE pm_planning.publications SET outline_doc_id=$3,published_hash=$4,
    last_written_at=now(),owner_token=NULL,lease_until=NULL,in_flight_hash=NULL
    WHERE id=$1 AND owner_token=$2 AND lease_until>now()`,[claim.rowId,claim.token,doc.id,written]);
  if(!changed.rowCount)throw Error('Outline document creation fence changed');
  return written===hash?{state:'published',documentId:doc.id,hash}:{state:'debounced',due:Date.now()+300000,documentId:doc.id};
}

async function publishPlan(pool,scope,{collectionId,documentId,reviewUrl,trackerByKey},call){
  const plan=await readPlan(pool,scope);
  if(!plan)throw Error('No story plan to publish');
  const collection=await call('collections.info',{id:collectionId});
  if(collection.id!==collectionId||collection.name!=='Story Plans')throw Error('Story Plans collection binding changed');
  const marker='auto-pm-publication:'+scope.epicId;
  const {markdown}=renderStoryPlan({epicTitle:'Epic '+scope.epicId,version:plan.version,reviewUrl,
    items:plan.items.map(item=>({...item,wpId:item.trackerWorkPackageId==null?null:Number(item.trackerWorkPackageId)})),
    trackerByKey});
  const desired=markdown+'\n'+marker+'\n',hash=digest(desired);
  const db=await pool.connect();
  try{
    if(!documentId){
      const binding=await bindGeneratedPage(db,scope,plan.id,plan.epoch,collectionId,marker,desired,hash,call);
      if(!binding.id)return binding;
      documentId=binding.id;
    }
    const current=await call('documents.info',{id:documentId});
    if(current.id!==documentId||current.collectionId!==collectionId||!String(current.text).split(/\r?\n/).includes(marker))
      throw Error('Bind the existing generated page before overwriting');
    const claim=await transaction(db,async()=>{
      assertMode(await lockProjectMode(db,scope.projectId),'incremental',plan.epoch);
      const {rows:[active]}=await db.query(`SELECT id FROM pm_planning.story_plans
        WHERE epic_id=$1 AND project_id=$2 AND status<>'superseded'`,[scope.epicId,scope.projectId]);
      if(active?.id!==plan.id)throw Error('Plan changed before publication');
      const {rows:[row]}=await db.query(`INSERT INTO pm_planning.publications
        (id,project_id,epic_id,collection_id,outline_doc_id,desired_markdown,desired_hash)
        VALUES ($1,$2,$3,$4,$5,$6,$7)
        ON CONFLICT(epic_id) DO UPDATE SET
          desired_markdown=CASE WHEN publications.owner_token IS NULL THEN EXCLUDED.desired_markdown ELSE publications.desired_markdown END,
          desired_hash=CASE WHEN publications.owner_token IS NULL THEN EXCLUDED.desired_hash ELSE publications.desired_hash END
        WHERE publications.collection_id=EXCLUDED.collection_id AND publications.outline_doc_id=EXCLUDED.outline_doc_id
        RETURNING *`,[randomUUID(),scope.projectId,scope.epicId,collectionId,documentId,desired,hash]);
      if(!row)throw Error('Publication already has another document binding');
      if(row.owner_token){
        if(new Date(row.lease_until)>new Date())return {state:'busy'};
        if(digest(current.text)!==row.in_flight_hash&&
          !(digest(row.desired_markdown)===row.in_flight_hash&&matchesRendition(current.text,row.desired_markdown)))
          return {state:'reconciliation_required'};
        await db.query(`UPDATE pm_planning.publications SET published_hash=$2,last_written_at=now(),
          owner_token=NULL,lease_until=NULL,in_flight_hash=NULL WHERE id=$1`,[row.id,row.in_flight_hash]);
        return {state:row.in_flight_hash===hash?'published':'debounced',documentId,
          ...(row.in_flight_hash!==hash?{due:Date.now()+300000}:{})};
      }
      const due=publicationDue({desiredHash:hash,publishedHash:row.published_hash,lastWrittenAt:row.last_written_at},Date.now());
      if(due===null)return {state:matchesRendition(current.text,desired)?'unchanged':'reconciliation_required'};
      if(due>Date.now())return {state:'debounced',due};
      const token=randomUUID();
      await db.query(`UPDATE pm_planning.publications SET owner_token=$2,lease_until=${require("./timeout-policy.cjs").sqlExpiry("workspace.planning-outline.lease.2","now()")},in_flight_hash=$3 WHERE id=$1`,[row.id,token,hash]);
      return {id:row.id,token};
    });
    if(!claim.token)return claim;
    const result=await call('documents.update',{id:documentId,text:desired,append:false});
    if(result.id!==documentId||result.collectionId!==collectionId||!matchesRendition(result.text,desired))
      throw Error('Outline did not confirm the intended overwrite');
    const updated=await db.query(`UPDATE pm_planning.publications SET published_hash=$3,last_written_at=now(),owner_token=NULL,lease_until=NULL,in_flight_hash=NULL
      WHERE id=$1 AND owner_token=$2 AND lease_until>now()`,[claim.id,claim.token,hash]);
    if(!updated.rowCount)throw Error('Outline publication fence changed');
    return {state:'published',documentId,hash};
  }finally{db.release();}
}
module.exports={writeEpicDocument,organizeEpicClarifications,outlineClient,linkedDevelopmentPlan,publishPlan,findGeneratedPage,matchesRendition,containsRendition,
  featureDocuments,ensureOutlinePath,listCollectionDocuments,rendition};
