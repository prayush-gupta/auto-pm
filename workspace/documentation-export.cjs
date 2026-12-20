const {legacyWrite}=require('./planning-modes.cjs');
const {createHash}=require('node:crypto');
const {criterionLine}=require('./artifact-contracts.cjs');
const {chat,clean,gateway,usingProject}=require('./services.cjs');
const {save}=require('./journey.cjs');
const {ensureOpenProject}=require('./backlog.cjs');
const {stageIds,nextStage,planned,documentationOrder,storyBlockers,staleDependents}=require('./documentation.cjs');
const {ensureCollection,ensureDocumentGroup,ensureFeaturePage,documentationClient,orderProjectCollections}=require('./outline-collections.cjs');
const {ensureOutlinePath,listCollectionDocuments,matchesRendition}=require('./planning-outline.cjs');
function artifactTitle(key, run) {
  if(key==='validation/report')return 'Validation Report';
  if(run?.stagedPages?.[key])return run.stagedPages[key].title;
  const parts = key.split('/');
  const slug = parts.at(-1).replace(/\.json$/i, '');
  if (parts[0] === 'technical' && parts[1] === 'lld') {
    const versions = run?.artifacts?.['technical/hld'];
    const approved = run?.approved?.['technical/hld'];
    const components = versions?.[approved - 1]?.data ?? versions?.at(-1)?.data;
    const component = Array.isArray(components) && components.find(row => row?.id === slug && row.layer === parts[2]);
    const name = typeof component?.name === 'string' && component.name.trim();
    return name ? name + ' (' + slug + ')' : 'Low-Level Design (' + slug + ')';
  }
  if (parts[0] === 'functional' && parts[1] === 'features') {
    const register = 'thesis/features';
    const versions = run?.artifacts?.[register];
    const features = versions?.[run?.approved?.[register] - 1]?.data ?? versions?.at(-1)?.data;
    const name = Array.isArray(features) && features.find(feature => feature.id === slug)?.name;
    if (typeof name === 'string' && name.trim()) {
      return name.trim().replace(/(^|\s)(\p{L})/gu, (_, space, letter) => space + letter.toUpperCase());
    }
    return 'Feature ' + slug;
  }
  const names = {api:'API', hld:'High-Level Design', lld:'Low-Level Design', qa:'QA', ux:'UX', ui:'UI', rag:'RAG'};
  return slug.split(/[-_\s]+/).map(word =>
    names[word.toLowerCase()] || word.charAt(0).toUpperCase() + word.slice(1)).join(' ');
}

const documentTypes={
  thesis:'Product Thesis',
  functional:'Functional Documentation',
  ux:'UX Package',
  technical:'Technical Documentation',
  pm:'Project Management',
  validation:'Validation',
};

async function orderedOutlineSiblings(call,collectionId,parentDocumentId){
  const tree=await call('collections.documents',{id:collectionId});
  function find(nodes){
    for(const node of nodes){
      if(node.id===parentDocumentId)return node;
      const found=find(node.children??[]);
      if(found)return found;
    }
  }
  if(!Array.isArray(tree))throw Error('Outline did not return the project document order.');
  const siblings=parentDocumentId?find(tree)?.children:tree;
  if(!Array.isArray(siblings)||siblings.some(node=>!node.id))throw Error('Outline did not return the category document order.');
  return siblings.map(node=>node.id);
}

async function placeOutlinePage(call,collectionId,parentDocumentId,id,beforeId){
  const siblings=await orderedOutlineSiblings(call,collectionId,parentDocumentId);
  const from=siblings.indexOf(id);
  const index=beforeId?siblings.indexOf(beforeId):siblings.length;
  if(from<0||index<0||id===beforeId)throw Error('The Outline page position changed. Retry publishing.');
  const expected=siblings.filter(sibling=>sibling!==id);
  expected.splice(from<index?index-1:index,0,id);
  if(expected.some((sibling,position)=>sibling!==siblings[position])){
    // Outline measures the destination against the order before removing the moved page.
    await call('documents.move',{id,collectionId,...(parentDocumentId?{parentDocumentId}:{}),index});
    const placed=await orderedOutlineSiblings(call,collectionId,parentDocumentId);
    if(placed.length!==expected.length||placed.some((sibling,position)=>sibling!==expected[position]))
      throw Error('Outline did not confirm the intended page order. Retry publishing.');
  }
  return expected;
}

async function orderPublishedDocumentation(call,p){
  const {id:collectionId,groups={},rootId}=p.content.outlineCollection??{};
  if(!collectionId)return;
  const run=p.content.documentation;
  const groupIds=['intake',...Object.keys(documentTypes)].map(type=>groups[type]).filter(Boolean);
  const pageIds=documentationOrder(run).map(key=>run.exports?.[key]).filter(Boolean);
  pageIds.push(...Object.values(run.manualPages??{}).map(page=>page.id).filter(Boolean));
  if(groupIds.length+pageIds.length<2)return;
  const collection=await call('collections.info',{id:collectionId});
  if(collection.sort&&(collection.sort.field!=='index'||collection.sort.direction!=='asc')){
    const updated=await call('collections.update',{id:collectionId,sort:{field:'index',direction:'asc'}});
    if(updated.sort?.field!=='index'||updated.sort?.direction!=='asc')
      throw Error('Outline did not confirm manual document sorting.');
  }
  const tree=await call('collections.documents',{id:collectionId});
  if(!Array.isArray(tree))throw Error('Outline did not return the project document order.');
  async function orderSiblings(nodes,parentId){
    let siblings=nodes.map(node=>node.id);
    const ids=parentId===groups.intake&&parentId?(p.content.pages??[]).map(page=>page.id):
      parentId&&parentId!==rootId?pageIds:[...groupIds,...pageIds];
    const present=ids.filter(id=>siblings.includes(id));
    for(let i=present.length-2;i>=0;i--){
      if(siblings.indexOf(present[i])>siblings.indexOf(present[i+1]))
        siblings=await placeOutlinePage(call,collectionId,parentId,present[i],present[i+1]);
    }
    for(const node of nodes){
      if(node.children?.length)await orderSiblings(node.children,node.id);
    }
  }
  if(rootId){
    const root=tree.find(n=>n.id===rootId);
    if(!root)throw Error('Missing Outline feature root');
    await orderSiblings(root.children||[],rootId);
  }else await orderSiblings(tree);
}

async function addDocumentationPage(db,p,{category,title,brief,requestId},actor){
  if(!actor)throw Error('Sign in to add documentation.');
  const run=p.content.documentation;
  if(!run||!Object.hasOwn(documentTypes,category)||category==='validation'||
    (category==='ux'&&run.stageVersion!==2))
    throw Error('Choose a project documentation category.');
  if(typeof requestId!=='string'||!/^[a-f0-9-]{36}$/i.test(requestId)||
    typeof title!=='string'||!title.trim()||title.trim().length>160||
    typeof brief!=='string'||!brief.trim()||brief.length>32000)
    throw Error('Enter a title and a description within the allowed lengths.');
  const key=category+'/custom/'+requestId;
  if(run.manualPages?.[requestId]||run.stagedPages?.[key])return;
  const topic={title:title.trim(),category,brief:brief.trim()};
  const hasOutline=Object.values(run.exports??{}).some(Boolean)||(p.content.pages??[]).some(page=>page.id);
  if(hasOutline){
    (run.manualPages??={})[requestId]=topic;
  }else{
    const stage={thesis:0,functional:1,ux:4,technical:2,pm:3}[category];
    if(stage===run.stage&&run.status==='exporting')throw Error('Finish the current Outline export before adding a topic to this category.');
    (run.stagedPages??={})[key]=topic;
    if(stageIds(run).indexOf(stage)<=stageIds(run).indexOf(run.stage)){
      run.manifest=planned(run);
      if(run.status==='in_review')run.status='generating';
    }
  }
  await save(db,p,actor,'Added documentation topic',{title:topic.title,category});
}

async function generateDocumentationPage(db,p,{requestId,answers},actor,write=chat){
  const pages=p.content.documentation?.manualPages??{};
  const page=Object.hasOwn(pages,requestId)?pages[requestId]:null;
  if(!actor||!page||page.id||page.text)throw Error('Select an unpublished documentation topic to generate.');
  const questions=page.questions??[];
  if(questions.length&&(!Array.isArray(answers)||answers.length!==questions.length))
    throw Error('Answer each clarification question before continuing.');
  const clarifications=[...(page.clarifications??[]),...questions.map((question,index)=>
    ({question,answer:clean(answers[index],'clarification answer',4000)}))];
  const result=await usingProject(p,()=>write(
    'Prepare one project documentation page from the supplied topic and clarification answers. '+
    'Ask up to four specific questions only for unresolved decisions that materially affect the page. Do not repeat answered questions. '+
    'If clarification is needed, return questions and an empty markdown string. '+
    'Otherwise return an empty questions array and the complete page body in Markdown, labeling assumptions.',
    [{role:'user',content:JSON.stringify({project:p.name,category:documentTypes[page.category],
      title:page.title,brief:page.brief,clarifications})}],true,
    {role:'writer',schema:{type:'object',required:['questions','markdown'],additionalProperties:false,
      properties:{questions:{type:'array',maxItems:4,items:{type:'string'}},markdown:{type:'string'}}}}));
  if(!Array.isArray(result?.questions)||result.questions.length>4||
    result.questions.some(value=>typeof value!=='string'||!value.trim()||value.length>500)||
    (!result.questions.length&&(typeof result.markdown!=='string'||!result.markdown.trim())))
    throw Error('The local writer returned an unusable draft. Try generating again.');
  page.clarifications=clarifications;
  page.questions=result.questions.map(question=>question.trim());
  if(!page.questions.length)page.text=result.markdown.trim();
  await save(db,p,actor,page.questions.length?'Requested page clarification':'Generated documentation draft',{title:page.title});
}

async function publishDocumentationPage(db,p,{requestId,key,confirmation,integrationConnectionId},actor,outline){
  if(!actor)throw Error('Sign in to publish documentation.');
  const run=p.content.documentation;
  const pages=run?.manualPages??{};
  const page=Object.hasOwn(pages,requestId)?pages[requestId]:null;
  const version=run?.approved?.[key];
  const artifact=version?run.artifacts[key]?.[version-1]:null;
  if(!page&&!artifact)throw Error('Select an approved artifact or a completed draft.');
  const body=page?.text??artifact?.body;
  if(!body?.trim()||page?.questions?.length)throw Error('Generate a complete draft before publishing.');
  if(artifact&&run.status==='exporting'&&!run.exports?.[key])
    throw Error('Finish the approved stage export before publishing this page individually.');
  const title=page?.title??artifactTitle(key,run);
  const binding=run?.integrationPublications?.[key];
  if(binding&&!integrationConnectionId)throw Error('Continue publication through the existing documentation connection.');
  if(integrationConnectionId){
    if(page||!artifact||!key)throw Error('Select a currently approved artifact for this integration.');
    const destination=run.integrationPublications?.[key];
    if(destination&&destination.connectionId!==integrationConnectionId)
      throw Error('This artifact already has a publication destination.');
    const integration=require('./integrations/index.cjs');
    if(destination?.externalId&&destination.version===version){
      const observed=await integration.nativeOperation(p.id,integrationConnectionId,'getDocument',{externalId:destination.externalId});
      if(observed.state!=='succeeded')return {state:observed.state,error:observed.error};
      if(observed.data?.revision!==destination.revision)return {state:'failed',error:{
        code:'REVISION_CONFLICT',message:'The external document changed. Review the current revision before publishing.',retryable:false}};
      return {state:'unchanged',publication:destination};
    }
    const fingerprint=createHash('sha256').update(JSON.stringify([key,version,title,body])).digest('hex');
    if(destination?.pendingFingerprint&&destination.pendingFingerprint!==fingerprint)
      throw Error('Reconcile the saved publication attempt before publishing another revision.');
    if(!destination?.pendingFingerprint){
      (run.integrationPublications??={})[key]={...destination,connectionId:integrationConnectionId,pendingFingerprint:fingerprint};
      await save(db,p,actor,'Reserved approved integration document destination',{key,version,connectionId:integrationConnectionId});
    }
    const result=await integration.nativeOperation(p.id,integrationConnectionId,
      destination?.externalId?'updateDocument':'createDocument',{title,content:body,
       ...(destination?.externalId?{externalId:destination.externalId,expectedRevision:destination.revision}:{})},{
       requestKey:'artifact:'+fingerprint,
       async authorizePublish(scope){
        const {rows}=await db.query('SELECT content FROM pm_workspace.features WHERE id=$1 AND parent_project_id=$2',[p.id,scope.projectId]);
        const current=rows[0]?.content?.documentation;
        return current?.approved?.[key]===version&&current.artifacts?.[key]?.[version-1]?.body===body;
       }
      });
    if(result.state==='succeeded'&&result.receipt?.externalId){
      (run.integrationPublications??={})[key]={...result.receipt,connectionId:integrationConnectionId,version};
      await save(db,p,actor,'Published approved integration document',{key,version,connectionId:integrationConnectionId});
      return {state:'published',publication:run.integrationPublications[key]};
    }
    return {state:result.state,error:result.error};
  }
  const category=page?.category??key.split('/')[0];
  const currentId=page?.id??run.exports?.[key];
  if(require('./diagram-lifecycle.cjs').covers(p.id,currentId)&&(await db.query(
    "SELECT 1 FROM pm_planning.diagram_registry WHERE project_id=$1 AND document_key=$2 AND (published_mermaid_hash IS NOT NULL OR status='approved') LIMIT 1",
    [p.id,currentId])).rowCount)
    throw Error('Use the existing document approval view to publish managed diagram changes.');
  const call=outline??documentationClient(p.id);
  const collectionId=await ensureCollection(db,p,save,call);
  const documents=await listCollectionDocuments(call,collectionId,p.content.outlineCollection.rootId);
  const archiveId=documents.find(doc=>doc.title==='Archive'&&(doc.parentDocumentId??null)===(documents.rootId??null))?.id;
  const groupId=p.content.outlineCollection.groups?.[category];
  const identity=createHash('sha256').update(JSON.stringify([p.id,key??requestId,version??null,body])).digest('hex');
  const marker='Auto-PM publication reference: '+identity;
  const bound=currentId?await call('documents.info',{id:currentId}).catch(error=>{
    if(error.status===404)return null;
    throw error;
  }):null;
  if(bound&&(documents.rootId&&!documents.some(d=>d.id===bound.id)||bound.id!==currentId||bound.collectionId!==collectionId||!bound.updatedAt))
    throw Error('Outline did not verify the current page in this project.');
  const candidates=documents.filter(doc=>doc.title===title);
  let doc;
  for(const candidate of candidates){
    const recordedRevision=page?.updatedAt??run.publishedOutlineRevisions?.[key];
    if(candidate.id===bound?.id&&bound.updatedAt!==recordedRevision)continue;
    const found=candidate.id===bound?.id?bound:await call('documents.info',{id:candidate.id});
    if((!archiveId||found.parentDocumentId!==archiveId)&&found.text?.split(/\r?\n/).includes(marker)){doc=found;break;}
  }
  if(currentId&&doc?.id===currentId){
    await db.query('INSERT INTO pm_workspace.events(project,actor,action,detail) VALUES($1,$2,$3,$4)',
      [p.id,actor,'Outline page already current',{title,id:currentId}]);
    return {state:'unchanged'};
  }
  const alreadyArchived=Boolean(bound&&archiveId&&bound.parentDocumentId===archiveId);
  let parentDocumentId=doc?.parentDocumentId??(bound&&!alreadyArchived?bound.parentDocumentId:undefined);
  if(parentDocumentId===undefined){
    parentDocumentId=documents.some(entry=>entry.id===groupId)?groupId:
      await ensureOutlinePath(call,collectionId,documents,['Additional Documentation',documentTypes[category]]);
  }
  const siblings=candidates.filter(entry=>entry.id!==doc?.id&&(entry.parentDocumentId??null)===(parentDocumentId??null));
  if(!bound&&siblings.length>1)throw Error('Multiple Outline pages have this title in the selected category.');
  const previous=bound??(siblings[0]?await call('documents.info',{id:siblings[0].id}):null);
  if(previous&&(previous.collectionId!==collectionId||!previous.updatedAt))throw Error('Outline did not verify the existing page.');
  if(previous&&(!confirmation||confirmation.id!==previous.id||
    (confirmation.revision!==previous.updatedAt&&!(alreadyArchived&&doc)))){
    return {state:'confirm',title:previous.title,id:previous.id,revision:previous.updatedAt};
  }
  doc??=await call('documents.create',{title,collectionId,...(parentDocumentId?{parentDocumentId}:{}),
    publish:true,fullWidth:true,text:body+'\n\n'+marker});
  async function verifyPage(){
    const page=await call('documents.info',{id:doc.id});
    if(page.id!==doc.id||page.collectionId!==collectionId||(page.parentDocumentId??null)!==(parentDocumentId??null)||
      !page.publishedAt||!page.text?.split(/\r?\n/).includes(marker))
      throw Error('Outline did not confirm the new documentation page.');
    return page;
  }
  await verifyPage();
  if(previous&&!alreadyArchived){
    const archive=await ensureOutlinePath(call,collectionId,documents,['Archive']);
    const ordered=await placeOutlinePage(call,collectionId,parentDocumentId,doc.id,previous.id);
    const fresh=await call('documents.info',{id:previous.id});
    if(fresh.updatedAt!==previous.updatedAt)throw Error('The Outline page changed. Confirm the latest revision before archiving.');
    await call('documents.move',{id:previous.id,parentDocumentId:archive});
    const archived=await call('documents.info',{id:previous.id});
    if(archived.id!==previous.id||archived.collectionId!==collectionId||archived.parentDocumentId!==archive)
      throw Error('Outline did not confirm the previous page was moved to Archive.');
    const remaining=await orderedOutlineSiblings(call,collectionId,parentDocumentId);
    const expected=ordered.filter(id=>id!==previous.id);
    if(remaining.length!==expected.length||remaining.some((id,index)=>id!==expected[index]))
      throw Error('Outline did not confirm the replacement order after archiving.');
  }else if(!alreadyArchived)await placeOutlinePage(call,collectionId,parentDocumentId,doc.id);
  const confirmed=await verifyPage();
  if(page){
    Object.assign(page,{id:doc.id,publishedText:body,updatedAt:confirmed.updatedAt});
    delete page.refreshSuggested;
  }
  else{
    (run.exports??={})[key]=doc.id;
    (run.publishedVersions??={})[key]=version;
    (run.publishedOutlineRevisions??={})[key]=confirmed.updatedAt;
  }
  p.content.pages=(p.content.pages??[]).filter(entry=>entry.id!==currentId&&entry.id!==previous?.id&&entry.id!==doc.id);
  p.content.pages.push({id:doc.id,title,collectionId});
  await save(db,p,actor,'Published documentation page',{id:doc.id,title,category,archivedId:previous?.id});
  return {state:'published'};
}

async function editDocumentationPage(db,p,{requestId,content},actor){
  const run=p.content.documentation;
  const pages=run?.manualPages??{};
  const page=Object.hasOwn(pages,requestId)?pages[requestId]:null;
  if(!actor||!page?.text)throw Error('Select a documentation draft to edit.');
  const body=clean(content,'artifact Markdown',32000);
  if(body===page.text)return;
  if(run.refreshReviews)delete run.refreshReviews['manual:'+requestId];
  if(page.id){
    page.publishedText??=page.text;
    staleDependents(run,'manual:'+requestId,{body:page.text});
  }
  page.text=body;
  await save(db,p,actor,'Saved human artifact revision',{title:page.title});
}

function documentationSyncCandidates(run,{includeUnpublishedSuggestions=false}={}){
  const candidates=[];
  for(const [key,version] of Object.entries(run.approved)){
    const documentId=run.exports?.[key];
    const versions=run.artifacts[key];
    const current=versions?.[version-1];
    if(!current)continue;
    if(!documentId){
      if(includeUnpublishedSuggestions&&current.origin==='merge')
        candidates.push({title:artifactTitle(key,run),key,body:current.body,previousBody:versions[version-2]?.body,
          canPublish:run.status!=='exporting',modelSuggested:true});
      continue;
    }
    const publishedVersion=run.publishedVersions?.[key];
    const published=versions[(publishedVersion??0)-1];
    const modelSuggested=versions.slice(publishedVersion??version-1,version).some(revision=>revision?.origin==='merge');
    if(published?published.body!==current.body:['human','merge'].includes(current.origin))
      candidates.push({title:artifactTitle(key,run),key,body:current.body,previousBody:published?.body,documentId,legacy:!published,modelSuggested});
  }
  for(const [requestId,page] of Object.entries(run.manualPages??{})){
    if(page.id&&page.publishedText!==undefined&&page.publishedText!==page.text)
      candidates.push({title:page.title,requestId,previousBody:page.publishedText,body:page.text,documentId:page.id});
  }
  return candidates;
}

async function syncDocumentation(db,p,actor,outline,selection={}){
  const run=p.content.documentation;
  if(!actor||!run)throw Error('Sign in and open project documentation to sync it.');
  const keyOf=target=>target.key??'manual:'+target.requestId;
  const selectable=selection.publishKeys!==undefined||selection.refreshKeys!==undefined;
  const pending=documentationSyncCandidates(run,{includeUnpublishedSuggestions:selectable});
  const publishKeys=selection.publishKeys??[],refreshKeys=selection.refreshKeys??[];
  if(selectable){
    if(!Array.isArray(publishKeys)||!Array.isArray(refreshKeys)||[...publishKeys,...refreshKeys].some(key=>typeof key!=='string')||
      new Set([...publishKeys,...refreshKeys]).size!==publishKeys.length+refreshKeys.length)
      throw Error('Select one action per document.');
    const candidates=new Map(pending.map(target=>[keyOf(target),target]));
    if(publishKeys.some(key=>!candidates.has(key)||candidates.get(key).canPublish===false||run.stale?.[key])||
      refreshKeys.some(key=>!candidates.has(key)&&!Object.hasOwn(run.stale??{},key)))
      throw Error('A selected document changed. Review the current refresh results.');
  }
  const candidates=selectable?pending.filter(target=>publishKeys.includes(keyOf(target))):pending;
  if(refreshKeys.length){
    run.stale??={};
    for(const key of refreshKeys){
      run.stale[key]??='Marked for another refresh by the reviewer.';
      if(run.refreshReviews)delete run.refreshReviews[key];
    }
    await save(db,p,actor,'Marked documents for refresh',{keys:refreshKeys});
  }
  const result={published:[],unchanged:[],failed:[],...(selectable?{markedForRefresh:[...refreshKeys]}:{})};
  const call=outline??(candidates.length||(!selectable&&p.content.outlineCollection?.id)?documentationClient(p.id):null);
  for(const {title,body,legacy,key,requestId} of candidates){
    const target={key,requestId};
    try{
      if(legacy){
        const previous=await call('documents.info',{id:run.exports[target.key]}).catch(error=>{
          if(error.status===404)return null;
          throw error;
        });
        if(previous&&matchesRendition(previous.text,body)){
          (run.publishedVersions??={})[target.key]=run.approved[target.key];
          await save(db,p,actor,'Verified current Outline version',{key:target.key});
          result.unchanged.push(title);
          continue;
        }
      }
      let outcome=await publishDocumentationPage(db,p,target,actor,call);
      if(outcome.state==='confirm')
        outcome=await publishDocumentationPage(db,p,{...target,confirmation:outcome},actor,call);
      if(outcome.state==='confirm')throw Error('The Outline page changed during sync. Retry to check the latest copy.');
      result[outcome.state].push(title);
    }catch(error){result.failed.push({title,error:error.message});}
  }
  if(call&&p.content.outlineCollection?.id&&!selectable){
    try{
      await orderPublishedDocumentation(call,p);
      await orderProjectCollections(db,call,p.id);
    }catch(error){result.failed.push({title:'Outline navigation order',error:error.message});}
  }
  await db.query('INSERT INTO pm_workspace.events(project,actor,action,detail) VALUES($1,$2,$3,$4)',
    [p.id,actor,'Synced documentation with Outline',{title:result.published.length+
      (result.published.length===1?' page published':' pages published')+
      (result.failed.length?' · '+result.failed.length+' could not be published':''),...result}]);
  return result;
}

// The final gate collects every approved page, including locally retained stages.
// Never skip an existing Outline destination, a partial binding or an in-flight write.
function deferIntermediateExport(p,env=process.env){
  const run=p.content.documentation;
  if(p.state!=='documentation'||run?.stageVersion!==2||run.status!=='exporting'||
     ![0,1,4,2].includes(run.stage)||env.OUTLINE_PLANNING_URL||env.OUTLINE_PLANNING_TOKEN||
     p.content.outlineCollection?.id||Object.keys(p.content.outlinePending??{}).length||
     Object.keys(run.exports??{}).length||!Array.isArray(run.exportKeys)||!Array.isArray(run.manifest)||
     run.exportKeys.length!==run.manifest.length||!run.manifest.every(key=>run.exportKeys.includes(key)&&
       run.approved?.[key]>0&&run.approved[key]===run.artifacts?.[key]?.length))return false;
  const next=nextStage(run);
  const manifest=planned({...run,stage:next});
  run.stage=next;
  run.manifest=manifest;
  run.status='generating';
  delete run.exportKeys;
  return true;
}

async function exportStage(db,p,outline){
  return require('./telemetry.cjs').withSpan('autopm.artifact.publish',{
    'autopm.project.id':p.id,'autopm.documentation.stage':p.content.documentation?.stage
  },()=>publishStage(db,p,outline));
}
async function publishStage(db,p,outline){
  const run=p.content.documentation;
  if(run?.status!=='exporting')throw Error('No approved stage is waiting to publish.');
  run.exports??={};
  if(!outline&&deferIntermediateExport(p)){
    await save(db,p,'system','Retained approved pages for final publication',{stage:run.stage});
    return;
  }
  const pendingKeys=new Set(run.exportKeys);
  const keys=documentationOrder(run).filter(key=>pendingKeys.has(key));
  const call=keys.some(key=>!run.exports[key])||p.content.outlineCollection?.id?(outline??documentationClient(p.id)):null;
  for(const key of keys){
    if(run.exports[key])continue;
    const collectionId=await ensureCollection(db,p,save,call);
    const type=key.split('/')[0];
    const parentDocumentId=await ensureDocumentGroup(db,p,save,type,documentTypes[type],call);
    const version=run.artifacts[key][run.approved[key]-1];
    const title=artifactTitle(key,run);
    const page=await ensureFeaturePage(db,p,save,{key:'stage:'+key,title,body:version.body,parentDocumentId},call);
    await placeOutlinePage(call,collectionId,parentDocumentId,page.id);
    run.exports[key]=page.id;
    (run.publishedVersions??={})[key]=run.approved[key];
    (run.publishedOutlineRevisions??={})[key]=page.updatedAt;
    p.content.pages.push({id:page.id,title,collectionId});
    await save(db,p,'outline','Exported approved artifact',{key,id:page.id});
  }
  if(pendingKeys.has('ux/package')&&run.exports['ux/package']){
    await require('./ux-delivery/outline-publication.cjs').publish(db,p,save,call??documentationClient(p.id));
  }
  if(call)await orderPublishedDocumentation(call,p);
  run.status=run.stage===3?'approved':'generating';
  if(nextStage(run)!==undefined){run.stage=nextStage(run);run.manifest=planned(run);}
  delete run.exportKeys;
  await save(db,p,'system','Completed approved stage export',{status:run.status});
}

function trackerPlan(p){
  const run=p.content.documentation;
  if(run?.epicReview)throw Error('Use Epic Review to prepare this project’s OpenProject backlog.');
  if(run?.status!=='approved'||run.stale['pm/work-breakdown.json'])throw Error('Approve G4 and resolve stale work breakdown before publishing.');
  const work=run.artifacts['pm/work-breakdown.json'][run.approved['pm/work-breakdown.json']-1].data;
  const items=p.content.items||{};
  const actions=[];
  for(const epic of work.epics||[]){
    const mapped=items[epic.id];
    actions.push({id:epic.id,type:5,action:mapped?.id?'skip':mapped?.pending?'pending':'create',in_progress:mapped?.in_progress===true});
    for(const story of (work.stories||[]).filter(item=>item.epic_id===epic.id)){
      const existing=items[story.id];
      actions.push({id:story.id,type:6,parent:epic.id,action:existing?.id?'skip':existing?.pending?'pending':'create',
        in_progress:existing?.in_progress===true});
    }
  }
  for(const milestone of work.milestones||[]){
    actions.push({id:milestone.id,type:'milestone',action:'describe',includes:milestone.includes||[]});
  }
  return {work,actions};
}

async function push(db,p,opts={}){
  const {work,actions}=trackerPlan(p);
  p.content.trackerPreview=actions;
  if(opts.preview){
    await save(db,p,'user','Prepared OpenProject publication preview',{count:actions.length});
    return;
  }
  const {pages,tasks}=storyBlockers(p.content.documentation);
  const blockers=[];
  if(pages.length)blockers.push('Resolve blocking decisions in '+pages.map(key=>artifactTitle(key,p.content.documentation)).join(', ')+'.');
  if(tasks.length)blockers.push('Complete blocking setup tasks: '+tasks.join(', ')+'.');
  if(blockers.length)throw Error('OpenProject creation is blocked. '+blockers.join(' '));
  if(actions.some(item=>item.in_progress))throw Error('In-progress work packages cannot be overwritten.');
  if(opts.integrationConnectionId)return pushIntegrationTracker(db,p,work,opts.integrationConnectionId,opts.actor);
  if(p.content.integrationTracker)throw Error('Continue publication through the existing tracker connection.');
  const project_id=await ensureOpenProject(db,p);
  const items=p.content.items??={};
  const publish=async (item,type,parent,description)=>{
    if(items[item.id]?.id)return items[item.id].id;
    const subject=clean(item.title,'work package title',180)+' [APM-'+p.id.slice(0,8)+'-'+item.id+']';
    items[item.id]={pending:true,title:item.title,type,parent,subject};
    await save(db,p,'openproject','Reserved work package key',{key:item.id});
    const payload={project_id,type_id:type,subject,description,parent_id:parent};
    const result=await legacyWrite(db,p,type===5?'tracker_epic':'tracker_story',item.id,payload,()=>gateway('create',payload));
    if(!Number.isSafeInteger(result.id)||result.id<1)throw Error('OpenProject did not confirm '+item.id);
    const criteria=item.acceptance_criteria?.map((row,i)=>typeof row==='string'?{id:'AC-'+(i+1),text:row}:row);
    items[item.id]={id:result.id,title:item.title,type,parent,lockVersion:result.lockVersion??result.lock_version??null,
      revision:item.id,...(criteria?{acceptance_criteria:criteria}:{})};
    if(type===6)require('./ux-delivery/handoff.cjs').associate(p,item,result.id);
    await save(db,p,'openproject','Published approved work package',{key:item.id,id:result.id});
    return result.id;
  };
  for(const epic of work.epics){
    const milestoneNote=(work.milestones||[]).filter(item=>(item.includes||[]).includes(epic.id))
      .map(item=>'- '+item.id+' '+item.title).join('\n');
    const parent=await publish(epic,5,null,[epic.description||epic.title,'Feature traces: '+epic.feature_ids.join(', '),
      milestoneNote?'## Milestones\n'+milestoneNote:''].filter(Boolean).join('\n\n'));
    for(const story of work.stories.filter(item=>item.epic_id===epic.id)){
      const tasks=work.tasks.filter(item=>item.story_id===story.id);
      await publish(story,6,parent,[story.outcome??story.title,
        ...require('./ux-delivery/handoff.cjs').publication(p.content.documentation,story),
        ...(story.scope?['## Scope',story.scope,'## Excluded',story.excluded,'## Implementation paths',story.areas.join(', '),
          '## Traces',story.traces_to.join(', ')]:[]),
        '## Acceptance criteria',story.acceptance_criteria.map(row=>'- [ ] '+(typeof row==='string'?row:criterionLine(row))).join('\n'),
        '## Tasks',tasks.map(task=>'- '+task.id+' '+task.title+' ('+task.assignee_kind+')').join('\n')].join('\n\n'));
    }
  }
  await save(db,p,'user','Completed approved OpenProject push',{project_id});
}
async function pushIntegrationTracker(db,p,work,connectionId,actor){
  const key='pm/work-breakdown.json';
  const run=p.content.documentation;
  const version=run.approved[key];
  const previous=p.content.integrationTracker;
  const publications=previous??{connectionId,items:{}};
  if(publications.connectionId!==connectionId||Object.values(p.content.items||{}).some(item=>item.id||item.pending))
    throw Error('Continue publication through the existing tracker destination.');
  if(!previous){
    p.content.integrationTracker=publications;
    await save(db,p,actor,'Reserved approved integration tracker destination',{connectionId});
  }
  const dispatch=require('./integrations/index.cjs').nativeOperation;
  const fingerprint=createHash('sha256').update(JSON.stringify(work)).digest('hex');
  async function authorizePublish(scope){
    const {rows}=await db.query('SELECT content FROM pm_workspace.features WHERE id=$1 AND parent_project_id=$2',[p.id,scope.projectId]);
    const latest=rows[0]?.content?.documentation;
    if(latest?.status!=='approved'||latest.stale?.[key]||latest.approved?.[key]!==version)return false;
    const data=latest.artifacts?.[key]?.[version-1]?.data;
    return Boolean(data)&&createHash('sha256').update(JSON.stringify(data)).digest('hex')===fingerprint;
  }
  function guard(result){
    if(result.state!=='succeeded'||!result.receipt?.externalId)
      throw Error(result.error?.message||'The tracker write needs reconciliation.');
    return result.receipt;
  }
  async function publish(item,kind,parent,content){
    const stable='work:'+fingerprint+':'+createHash('sha256').update(String(item.id)).digest('hex');
    const work={kind,title:item.title,content};
    const managedHash=createHash('sha256').update(JSON.stringify(work)).digest('hex');
    let receipt=Object.hasOwn(publications.items,item.id)?publications.items[item.id]:undefined;
    if(receipt?.pending&&receipt.pending!==stable)
      throw Error('Reconcile the saved tracker attempt before publishing another revision.');
    if(!receipt?.externalId||receipt.managedHash!==managedHash){
      const operation=receipt?.externalId?'updateWork':'createWork';
      if(!receipt?.pending){
        Object.defineProperty(publications.items,item.id,{value:{...receipt,pending:stable},writable:true,enumerable:true,configurable:true});
        await save(db,p,actor,'Reserved approved integration work',{key:item.id,connectionId});
      }
      const confirmed=guard(await dispatch(p.id,connectionId,operation,{
        work,...(receipt?.externalId?{externalId:receipt.externalId,expectedRevision:receipt.revision}:{})
      },{authorizePublish,requestKey:stable}));
      receipt={...confirmed,managedHash,parentId:receipt?.parentId};
      publications.items[item.id]=receipt;
      await save(db,p,actor,'Published approved integration work',{key:item.id,connectionId});
    }
    if(parent&&receipt.parentId!==parent.externalId){
      const related=guard(await dispatch(p.id,connectionId,'setRelations',{externalId:receipt.externalId,
        parentId:parent.externalId,expectedRevision:receipt.revision},{authorizePublish,requestKey:stable+':parent'}));
      receipt={...related,managedHash,parentId:parent.externalId};
      publications.items[item.id]=receipt;
      await save(db,p,actor,'Linked approved integration work',{key:item.id,connectionId});
    }
    return receipt;
  }
  for(const epic of work.epics){
    const parent=await publish(epic,'epic',null,epic.description||epic.title);
    for(const story of work.stories.filter(item=>item.epic_id===epic.id)){
      const criteria=story.acceptance_criteria.map(row=>'- [ ] '+(typeof row==='string'?row:criterionLine(row))).join('\n');
      const published=await publish(story,'story',parent,[story.outcome||story.title,
        ...require('./ux-delivery/handoff.cjs').publication(p.content.documentation,story),'## Acceptance criteria',criteria].join('\n\n'));
      for(const task of (work.tasks??[]).filter(item=>item.story_id===story.id)){
        const done=Array.isArray(task.definition_of_done)?task.definition_of_done.join('\n'):task.definition_of_done;
        await publish(task,'task',published,[task.description||task.title,done].filter(Boolean).join('\n\n'));
      }
    }
  }
  for(const item of [...work.stories,...(work.tasks??[])]){
    for(const dependency of item.depends_on??[]){
      const receipt=publications.items[item.id];
      const prerequisite=publications.items[dependency];
      if(!prerequisite?.externalId)throw Error('Publish the approved prerequisite before linking it.');
      if(receipt.dependencies?.includes(prerequisite.externalId))continue;
      const requestKey='dependency:'+createHash('sha256').update(JSON.stringify([fingerprint,item.id,dependency])).digest('hex');
      const confirmed=guard(await dispatch(p.id,connectionId,'setRelations',{
        externalId:receipt.externalId,dependencyId:prerequisite.externalId,expectedRevision:receipt.revision
      },{authorizePublish,requestKey}));
      publications.items[item.id]={...receipt,...confirmed,dependencies:[...receipt.dependencies??[],prerequisite.externalId]};
      await save(db,p,actor,'Linked approved tracker prerequisite',{key:item.id,connectionId});
    }
  }
  return {state:'published'};
}
module.exports={deferIntermediateExport,exportStage,push,trackerPlan,addDocumentationPage,generateDocumentationPage,publishDocumentationPage,editDocumentationPage,documentationSyncCandidates,syncDocumentation};
