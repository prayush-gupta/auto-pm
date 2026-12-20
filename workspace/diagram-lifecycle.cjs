const {randomUUID}=require('node:crypto');
const {hash,projectTransaction}=require('./planning-modes.cjs');
const {diagramEnabled,documentText,digest,snapshot,designSection,applyEdits,explicitSequence}=require('./diagram-engine.cjs');
const {runDiagramPass,diagramPromptVersion,diagramInference}=require('./diagram-pass.cjs');
const {dateValue,validateGantt,repairGanttTasks,regroupGanttPhases,repairMissingDependencies}=require('./diagram-gantt.cjs');
const {types,validate}=require('./diagram-validation.cjs');
const {outlineClient,listCollectionDocuments}=require('./planning-outline.cjs');

const uuid=/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;
const mode=process.env;
const enabled=diagramEnabled;
// Document selection follows each runtime project's linked collection/pages.
// Retain the export for saved callers; deployment-time document lists are retired.
function selected(){return [];}
const projectWide=(project,env=mode)=>enabled(project,env);
const configured=(project,env=mode)=>enabled(project,env);
const available=(project,env=mode)=>project.content?.settings?.diagramChecks!==false&&configured(project.id,env)&&uuid.test(project.content?.outlineCollection?.id??'');
const covers=(project,id,env=mode)=>uuid.test(id??'')&&(projectWide(project,env)||selected(project,env).includes(id));
function workspaceDocumentIds(project){
  const content=project.content??{},run=content.documentation;
  return new Set([...(content.pages??[]).map(page=>page.id),...Object.values(run?.exports??{}),
    ...Object.values(run?.manualPages??{}).map(page=>page.id),...(content.approved??[]).map(page=>page.id),...Object.values(content.bootstrap?.approvedSources||{}).map(page=>page.id)].filter(id=>uuid.test(id??'')));
}
async function publishedProjectDocuments(call,collectionId,linkedIds,rootId){
  const documents=await listCollectionDocuments(call,collectionId,rootId);
  const indexed=new Map(documents.map(doc=>[doc.id,doc]));
  return documents.filter(doc=>{
    if((linkedIds&&!linkedIds.has(doc.id))||!doc.publishedAt||doc.archivedAt||doc.deletedAt||doc.isCollectionPage)return false;
    for(let parent=doc;parent;parent=indexed.get(parent.parentDocumentId)){
      if(parent.archivedAt||parent.deletedAt||((!parent.parentDocumentId||parent.parentDocumentId===rootId)&&/^archive$/i.test(parent.title)))return false;
    }
    return true;
  }).map(doc=>doc.id);
}
const outline=project=>outlineClient({featureId:project.id});
function collection(project){
  const id=project.content?.outlineCollection?.id;
  if(!uuid.test(id??''))throw Error('Resolve this project’s Outline collection first.');
  return id;
}
async function executionStarted(db,project){
  const {rows:[result]}=await db.query(`SELECT
    EXISTS (SELECT 1 FROM pm_planning.epics WHERE project_id=$1 AND tracker_wp_id IS NOT NULL AND state='active')
    OR EXISTS (SELECT 1 FROM pm_planning.epic_registry WHERE project_id=$1 AND present) AS started`,[project]);
  return result.started;
}
async function supersedeGantt(db,project,env=mode){
  if(env.AUTO_PM_DIAGRAM_GANTT!=='1'||!configured(project,env)||!await executionStarted(db,project))return false;
  await db.query(`UPDATE pm_planning.diagram_registry SET status='superseded'
    WHERE project_id=$1 AND diagram_type='gantt' AND status<>'superseded'`,[project]);
  return true;
}
const sectionSource=(text,row)=>snapshot(text).sections
  .map(s=>row.diagram_type==='gantt'?[s.roadmapHash,s.roadmapSource]:[s.hash,s.source])
  .find(([key])=>key===row.source_hash)?.[1]??null;
async function read(call,id,collectionId){
  const page=await call('documents.info',{id});
  if(page.id!==id||page.collectionId!==collectionId||!page.publishedAt||!Number.isInteger(page.revision)||typeof page.text!=='string')
    throw Error('Outline could not verify this published document revision.');
  return page;
}
function previousSource(project,call,db){
  const run=project.content.documentation;
  return async (ref,row)=>{
    const match=/^workspace:([^@]+)@(\d+)$/.exec(ref);
    const version=match&&run?.artifacts?.[match[1]]?.[Number(match[2])-1]?.body;
    if(typeof version==='string')return sectionSource(version,row);
    const receipt=/^operation:([^@]+)$/.exec(ref);
    if(receipt&&uuid.test(receipt[1])){
      const {rows:[version]}=await db.query(`SELECT result_ref FROM pm_planning.operations
        WHERE id=$1 AND project_id=$2 AND kind='diagram_review'`,[receipt[1],project.id]);
      const result=version?.result_ref;
      if(result?.documentId===row.outline_doc_id&&result.state==='published')
        return sectionSource(result.approved.desired,row);
    }
    const recorded=/^outline:([^@]+)@(\d+)$/.exec(ref);
    if(!recorded||recorded[1]!==row.outline_doc_id)return null;
    const {data:revisions}=await call('revisions.list',{documentId:recorded[1],limit:25});
    for(const revision of revisions){
      const historical=await call('revisions.info',{id:revision.id});
      if(historical.documentId!==recorded[1])continue;
      const section=sectionSource(historical.text,row);
      if(section)return section;
    }
    return null;
  };
}
async function existingRevision(project,page,deps){
  const run=project.content.documentation;
  const key=Object.keys(run?.exports??{}).find(k=>run.exports[k]===page.id);
  const version=run?.publishedVersions?.[key]??run?.approved?.[key];
  if(key&&version&&documentText(run.artifacts?.[key]?.[version-1]?.body)===documentText(page.text))
    return 'workspace:'+key+'@'+version;
  if(deps.revisionRef)return deps.revisionRef(page);
  return 'outline:'+page.id+'@'+page.revision;
}
function applyAccepted(body,proposed,ids){
  const draft=snapshot(proposed),steps=[];
  let desired=documentText(body);
  for(const id of ids){
    const original=snapshot(desired),old=original.blocks.get(id),next=draft.blocks.get(id);
    let findText,replacement;
    if(old){
      findText=original.lines.slice(old.start,old.end).join('\n');
      replacement=next?draft.lines.slice(next.start,next.end).join('\n'):'';
      if(!next){
        if(original.lines[old.end]==='')findText+='\n\n';
        else if(original.lines[old.start-1]==='')findText='\n\n'+findText;
      }
    }else if(next){
      const section=original.sections.find(s=>s.key===next.section?.key);
      if(!section)throw Error('The diagram section no longer matches its reviewed content.');
      findText=original.lines[section.start];
      replacement=findText+'\n\n'+draft.lines.slice(next.start,next.end).join('\n');
    }else continue;
    const first=desired.indexOf(findText);
    if(first<0||desired.lastIndexOf(findText)!==first)
      throw Error('The diagram edit has no unique Outline patch anchor.');
    const before=digest(desired);
    desired=documentText(desired.slice(0,first)+replacement+desired.slice(first+findText.length));
    if(digest(desired)!==before)steps.push({before,after:digest(desired),findText,replacement});
  }
  return {desired,steps};
}

const failedCheck=review=>['failed','retry'].includes(review.state)||
  (['no_changes','published'].includes(review.state)&&review.findings?.some(finding=>
    finding.kind==='no_evidence'||(review.state==='published'&&finding.kind==='failed')));

async function prepare(pool,project,actor,deps){
  if(!actor||!available(project,deps.env)||!deps.retainResults||!deps.broker)throw Error('Diagram preparation is unavailable for this project.');
  const call=deps.outline??outline(project),collectionId=collection(project);
  const env=deps.env??mode;
  const failed=deps.failedOnly||deps.skipFailedWorkflows||deps.skipDocumentIds?.size?new Set((await list(pool,project.id,env)).filter(failedCheck)
    .map(review=>review.documentId)):null;
  const requested=id=>(!deps.failedOnly||failed.has(id))&&
    (!(deps.skipFailedWorkflows||deps.skipDocumentIds?.has(id))||!failed.has(id))&&
    (!deps.documentIds||deps.documentIds.includes(id));
  const linked=new Set([...workspaceDocumentIds(project)].filter(requested));
  const ids=projectWide(project.id,env)?(linked.size?await publishedProjectDocuments(call,collectionId,linked,project.content.outlineCollection?.rootId):[]):
    selected(project.id,env).filter(requested);
  const gantt=env.AUTO_PM_DIAGRAM_GANTT==='1',started=gantt&&await supersedeGantt(pool,project.id,env);
  const anchor=project.content.settings?.programStartDate??project.content.programStartDate??env.AUTO_PM_DIAGRAM_PROGRAM_START;
  const programStart=dateValue(anchor)===null?null:anchor;
  const loadSource=deps.loadSource??previousSource(project,call,pool);
  for(const [checked,id] of ids.entries()){
    deps.onProgress?.({checked,total:ids.length});
    const current=await read(call,id,collectionId),base=documentText(current.text);
    deps.onProgress?.({checked,total:ids.length,documentId:id,title:current.title});
    const {rowCount:pending}=await pool.query(`SELECT 1 FROM pm_planning.operations WHERE project_id=$1 AND kind='diagram_review'
      AND result_ref->>'documentId'=$2 AND result_ref->>'baseHash'=$3 AND result_ref->>'state' IN ('review','approved') LIMIT 1`,
    [project.id,id,digest(base)]);
    if(pending)continue;
    const {rows:[prior]}=deps.retryFailed?await pool.query(`SELECT id,result_ref->>'state' AS state,result_ref->'findings' AS findings FROM pm_planning.operations
      WHERE project_id=$1 AND kind='diagram_review' AND result_ref->>'documentId'=$2
        AND result_ref->>'baseHash'=$3 AND result_ref->>'outlineRevision'=$4
      ORDER BY created_at DESC,id DESC LIMIT 1`,[project.id,id,digest(base),String(current.revision)]):{rows:[]};
    const retryOf=prior&&failedCheck(prior)?prior.id:null;
    const fingerprint=hash([diagramPromptVersion,id,current.revision,current.title,digest(base),Boolean(deps.force),gantt,started,programStart,
      ...(deps.diagramFocus&&deps.diagramFocus!=='auto'?[deps.diagramFocus]:[]),
      ...(retryOf?[retryOf]:[])]);
    const key='diagram-review:'+project.id+':'+fingerprint;
    const {rows:[inserted]}=await deps.brokerDb.query(`INSERT INTO pm_planning.operations
      (id,project_id,kind,idempotency_key,request_hash,status,max_attempts,inference_actor)
      VALUES($1,$2,'diagram_review',$3,$4,'queued',1,$5)
      ON CONFLICT(idempotency_key) DO NOTHING
      RETURNING id,result_ref`,[randomUUID(),project.id,key,fingerprint,actor]);
    const op=inserted??(await deps.brokerDb.query('SELECT id,result_ref FROM pm_planning.operations WHERE idempotency_key=$1',[key])).rows[0];
    if(op.result_ref)continue;
    const result=await runDiagramPass(pool,{projectId:project.id,documentKey:id,outlineDocId:id,
      operationId:op.id,sourceSnapshotRef:await existingRevision(project,current,deps),markdown:base,documentTitle:current.title,liveMarkdown:base,force:deps.force===true,
      diagramFocus:deps.diagramFocus,programStart,executionStarted:started,retryOf},
    {...deps,loadSource});
    const candidates=result.changes.filter(x=>x.status==='proposed'&&['create','update','remove'].includes(x.action));
    const record={documentId:id,title:current.title,collectionId,outlineRevision:current.revision,baseHash:digest(base),
      findings:result.findings,candidates,patches:result.patches,decisions:{},state:candidates.length?'review':result.findings.some(f=>f.kind==='failed')?'failed':'no_changes'};
    if(record.state==='no_changes'&&result.findings.some(f=>['skipped','no_evidence'].includes(f.kind)))record.state='retry';
    await deps.brokerDb.query(`UPDATE pm_planning.operations SET status='succeeded',finished_at=now(),result_ref=$2
      WHERE id=$1 AND result_ref IS NULL`,[op.id,record]);
  }
  deps.onProgress?.({checked:ids.length,total:ids.length});
  return list(pool,project.id,deps.env);
}

async function list(db,project,env=mode){
  const ids=selected(project,env);
  if(!configured(project,env))return [];
  const {rows}=await db.query(`SELECT DISTINCT ON (result_ref->>'documentId') id,result_ref FROM pm_planning.operations
    WHERE project_id=$1 AND kind='diagram_review' AND result_ref->>'documentId' IS NOT NULL AND ($2::text[] IS NULL OR result_ref->>'documentId'=ANY($2::text[]))
    ORDER BY result_ref->>'documentId',created_at DESC,id DESC`,[project,projectWide(project,env)?null:ids]);
  return rows.map(({id,result_ref:{patches,approved,...record}})=>({id,...record,
    reviewHash:record.reviewHash??hash([record.baseHash,patches,record.decisions]),
    approvedHash:approved?.hash}));
}

async function lockedReview(db,project,operation,env){
  if(!uuid.test(operation??''))throw Error('Invalid diagram review.');
  const {rows:[row]}=await db.query(`SELECT result_ref FROM pm_planning.operations WHERE id=$1 AND project_id=$2
    AND kind='diagram_review' FOR UPDATE`,[operation,project]);
  const record=row?.result_ref;
  if(!record||!covers(project,record.documentId,env))throw Error('Diagram review is outside the selected documents.');
  const {rowCount}=await db.query(`SELECT 1 FROM pm_planning.operations newer
    JOIN pm_planning.operations current_review ON current_review.id=$3
    WHERE newer.project_id=$1 AND newer.kind='diagram_review' AND newer.result_ref->>'documentId'=$2
      AND newer.id<>current_review.id AND (newer.created_at,newer.id)>(current_review.created_at,current_review.id)
    LIMIT 1`,[project,record.documentId,operation]);
  if(rowCount)throw Error('A newer document review exists. Reload before continuing.');
  return record;
}
const save=(db,id,record)=>db.query('UPDATE pm_planning.operations SET result_ref=$2 WHERE id=$1',[id,record]);

async function publishedDiagrams(db,project,env=mode){
  const {rows}=await db.query(`SELECT diagram_id AS id,document_key AS "documentId",diagram_type AS type,section_heading AS "sectionHeading"
    FROM pm_planning.diagram_registry WHERE project_id=$1 AND ownership='agent' AND status='published'
    ORDER BY section_heading,diagram_id`,[project]);
  return rows.filter(row=>covers(project,row.documentId,env));
}

async function publishedSource(db,project,diagramId){
  if(!available(project)||!uuid.test(diagramId??''))return null;
  const {rows:[row]}=await db.query(`SELECT document_key, published_mermaid_hash FROM pm_planning.diagram_registry
    WHERE project_id=$1 AND diagram_id=$2 AND status='published' AND ownership='agent'`,[project.id,diagramId]);
  if(!row||!covers(project.id,row.document_key))return null;
  const page=await read(outline(project),row.document_key,collection(project));
  const doc=snapshot(page.text),block=doc.blocks.get(diagramId);
  return !page.archivedAt&&!page.deletedAt&&block?.hash===row.published_mermaid_hash&&!doc.duplicates.has(diagramId)?block:null;
}

async function changeType(pool,project,{reviewId,reviewHash,documentId,diagramId,type,feedback='',sourceCode,sourceHash},actor,deps){
  const env=deps.env??mode,call=deps.outline??outline(project);
  const manual=sourceCode!==undefined;
  if(manual){
    if(typeof sourceCode!=='string'||sourceCode.length>12000)throw Error('Enter up to 12,000 characters of Mermaid source.');
    const header=sourceCode.trim().split(/\r?\n/,1)[0].trim();
    type=/^(?:flowchart|graph)(?:\s|$)/.test(header)?'flowchart':header;
  }
  const roadmap=type==='gantt';
  if(!actor||!available(project,env)||(!manual&&(!deps.retainResults||!deps.broker)))throw Error('Diagram edits are unavailable.');
  if(!uuid.test(diagramId??'')||(!roadmap&&!types.includes(type)))throw Error('Select a valid diagram type.');
  if(typeof feedback!=='string'||feedback.length>500)throw Error('Keep the diagram comment to 500 characters.');
  feedback=feedback.trim();
  const published=reviewId===undefined;
  if(published&&!covers(project.id,documentId,env))throw Error('Select a valid published diagram.');
  const check=async db=>{
    if(published){
      const {rows:[latest]}=await db.query(`SELECT result_ref->>'state' AS state FROM pm_planning.operations
        WHERE project_id=$1 AND kind='diagram_review' AND result_ref->>'documentId'=$2
        ORDER BY created_at DESC,id DESC LIMIT 1`,[project.id,documentId]);
      if(['review','approved'].includes(latest?.state))
        throw Error('Finish the pending workflow review on this page before changing a published diagram.');
      const {rows:[row]}=await db.query(`SELECT diagram_type,published_mermaid_hash,source_snapshot_ref FROM pm_planning.diagram_registry
        WHERE diagram_id=$1 AND project_id=$2 AND document_key=$3 AND ownership='agent' AND status='published' FOR UPDATE`,
      [diagramId,project.id,documentId]);
      if(!row?.published_mermaid_hash)throw Error('The diagram is locked or no longer published.');
      return {record:{documentId,collectionId:collection(project)},candidate:{type:row.diagram_type,action:'update',status:'proposed'},row};
    }
    const record=await lockedReview(db,project.id,reviewId,env);
    const candidate=record.candidates.find(item=>item.id===diagramId);
    if(record.state!=='review'||!candidate?.code||reviewHash!==hash([record.baseHash,record.patches,record.decisions]))
      throw Error('Reload the current diagram proposal before changing its type.');
    const {rows:[row]}=await db.query(`SELECT source_snapshot_ref FROM pm_planning.diagram_registry
      WHERE diagram_id=$1 AND project_id=$2 AND document_key=$3 AND ownership='agent' AND status='proposed' FOR UPDATE`,
    [diagramId,project.id,record.documentId]);
    if(!row)throw Error('The diagram is locked or no longer awaiting review.');
    return {record,candidate,row};
  };
  const {record,candidate,row}=await projectTransaction(pool,check);
  if(!manual&&candidate.type===type&&!feedback)return;
  const collectionId=collection(project);
  const current=async expected=>{
    const page=await read(call,record.documentId,collectionId);
    if(page.archivedAt||page.deletedAt||record.collectionId!==collectionId||
      (!published&&(page.revision!==record.outlineRevision||digest(documentText(page.text))!==record.baseHash))||
      (expected&&(page.revision!==expected.revision||documentText(page.text)!==documentText(expected.text))))
      throw Error('Outline changed. Prepare a new review before changing the diagram type.');
    return page;
  };
  const page=await current();
  const doc=snapshot(page.text),block=doc.blocks.get(diagramId);
  if(published&&(!block||doc.duplicates.has(diagramId)||block.hash!==row.published_mermaid_hash))
    throw Error('The published diagram changed in Outline. Refresh the workflow check.');
  if(published&&manual&&block.hash!==sourceHash)throw Error('Reload the published source before saving.');
  const anchorSection=published?block.section:doc.sections.find(item=>item.key===candidate.sectionKey);
  const design=anchorSection&&designSection(doc,page.title);
  const section=design?.key===anchorSection?.key&&design?design:anchorSection;
  if(!section)throw Error('The diagram section no longer matches the review.');
  const ganttAvailable=async db=>env.AUTO_PM_DIAGRAM_GANTT==='1'&&section.roadmapSource&&!await executionStarted(db,project.id);
  if(roadmap&&!await ganttAvailable(pool))throw Error('Gantt charts require an eligible roadmap before execution starts.');
  const source=roadmap?section.roadmapSource:section.source;
  const anchor=project.content.settings?.programStartDate??project.content.programStartDate??env.AUTO_PM_DIAGRAM_PROGRAM_START;
  const programStart=roadmap&&dateValue(anchor)!==null?anchor:null;
  const chartEdit=Boolean(feedback)&&candidate.type===type;
  const priorPhases=chartEdit&&roadmap?candidate.provenance?.phases:undefined;
  const chart=priorPhases?{phases:priorPhases.map(({label,tasks})=>({label,tasks:tasks.map(task=>({
    id:task.id,label:task.label,milestone:task.milestone,
    start:{value:task.start.value,provenance:task.start.provenance},
    duration:{value:task.duration.value,provenance:task.duration.provenance},
  }))}))}:undefined;
  const operation={id:randomUUID(),project_id:project.id,kind:manual?'diagram_source_edit':'diagram_retype',inference_actor:actor};
  const key='diagram-retype:'+operation.id;
  await deps.brokerDb.query(`INSERT INTO pm_planning.operations
    (id,project_id,kind,idempotency_key,request_hash,status,max_attempts,inference_actor)
    VALUES($1,$2,$3,$4,$5,'queued',1,$6)`,[operation.id,project.id,operation.kind,key,hash([reviewId,reviewHash,documentId,diagramId,type,feedback,sourceCode]),actor]);
  let status='failed';
  try{
    const infer=diagramInference({...deps,operation});
    let proposed=manual?{type,mermaid:sourceCode,rationale:'Manually edited Mermaid source.'}:
      !feedback&&type==='sequenceDiagram'?explicitSequence(source):undefined;
    let result=proposed?await validate(proposed,source,{manual}):undefined;
    if(manual&&!result.code)throw Error('Could not save Mermaid source. '+result.reason);
    if(!result?.code)result=undefined;
    for(let attempt=1;!result?.code&&attempt<=3;attempt++){
      proposed=await infer({stepKey:'diagram:'+diagramId,attempt,chartEdit,section:source,heading:section.heading,
        requestedType:type,feedback:feedback||undefined,roadmap,programStart,previous:{mermaid:published?block.code:candidate.code,chart},
        repair:result&&{reason:result.reason,candidate:proposed}});
      if(proposed?.decision==='none'){
        result={reason:'The model could not find enough source evidence for the selected diagram type.'};
        continue;
      }
      if(chartEdit&&proposed?.decision==='diagram'){
        if(roadmap&&Array.isArray(proposed.gantt?.phases)){
          const previousTasks=priorPhases?.flatMap(phase=>phase.tasks)??[];
          for(const phase of proposed.gantt.phases){
            if(!Array.isArray(phase?.tasks))continue;
            phase.evidence=priorPhases?.find(prior=>prior.label===phase.label)?.evidence??phase.label;
            for(const task of phase.tasks){
              if(!task)continue;
              const prior=previousTasks.find(prior=>prior.id===task.id&&prior.label===task.label);
              for(const key of ['start','duration']){
                const field=task[key],previous=prior?.[key];
                if(field&&previous&&field.value===previous.value&&field.provenance===previous.provenance)
                  task[key]=previous;
              }
            }
          }
          const repaired=repairGanttTasks(proposed,source);
          const taskCount=entry=>entry.gantt.phases.reduce((count,phase)=>count+(phase?.tasks?.length??0),0);
          if(taskCount(repaired)!==taskCount(proposed)){
            result={reason:'Every edited task needs a label from the existing roadmap.'};
            continue;
          }
          proposed=regroupGanttPhases(repaired,source,section.heading);
        }
        proposed.type=type;
      }
      result=proposed?.decision==='diagram'&&proposed.type===type?
        await (roadmap?validateGantt(repairMissingDependencies(proposed),source,programStart):
          validate(proposed,source,{groundEdit:chartEdit,priorGrounding:candidate.grounding})):
        {reason:proposed?.reason??'Return a diagram of the exact requested type.'};
      if(result.code)break;
    }
    if(!result.code)throw Error('Could not generate the selected diagram type. '+result.reason);
    await projectTransaction(pool,async db=>{
      const {record:latest,row}=await check(db);
      await current(page);
      if(published&&(row.diagram_type!==candidate.type||row.published_mermaid_hash!==block.hash))
        throw Error('The published diagram changed. Reload before regenerating.');
      if(roadmap&&!await ganttAvailable(db))throw Error('Gantt charts are no longer available for this roadmap.');
      const mark='%% auto-diagram id='+diagramId;
      if(published)Object.assign(latest,{title:page.title,outlineRevision:page.revision,baseHash:digest(doc.text),
        patches:[{start:block.start,end:block.end,lines:['```mermaid',mark,...result.code.split('\n'),'```']}],
        candidates:[],decisions:{},findings:[],state:'review'});
      else{
        const patches=latest.patches.filter(patch=>patch.lines.includes(mark));
        if(patches.length!==1)throw Error('The diagram patch no longer matches its proposal.');
        const {lines}=patches[0],markerIndex=lines.indexOf(mark),end=lines.indexOf('```',markerIndex+1);
        if(end<0)throw Error('The diagram patch is incomplete.');
        lines.splice(markerIndex+1,end-markerIndex-1,...result.code.split('\n'));
      }
      const replacement={id:diagramId,action:candidate.action,status:candidate.status,type,code:result.code,
        sectionKey:section.key,sectionHeading:section.heading,sourceHash:roadmap?section.roadmapHash:section.hash,
        ...(manual?{manual:true}:{grounding:result.grounding??{nodes:proposed.nodes,edges:proposed.edges}}),rationale:proposed.rationale,
        ...(result.provenance?{provenance:result.provenance}:{})};
      latest.candidates=published?[replacement]:latest.candidates.map(item=>item.id===diagramId?replacement:item);
      delete latest.decisions[diagramId];
      await db.query(`UPDATE pm_planning.diagram_registry SET diagram_type=$2,source_hash=$3,status='proposed',
        section_key=$4,section_heading=$5,last_refreshed_at=now() WHERE diagram_id=$1`,
      [diagramId,type,replacement.sourceHash,section.key,section.heading]);
      await db.query(`INSERT INTO pm_planning.diagram_revisions(diagram_id,revision_hash,operation_id,source_snapshot_ref,proposal)
        VALUES ($1,$2,$3,$4,$5)`,[diagramId,hash([operation.id,replacement]),operation.id,row.source_snapshot_ref,replacement]);
      if(published)await db.query(`UPDATE pm_planning.operations SET kind='diagram_review',result_ref=$2,
        status='succeeded',finished_at=now() WHERE id=$1`,[operation.id,latest]);
      else await save(db,reviewId,latest);
    });
    status='succeeded';
  }finally{
    if(!published||status==='failed')
      await deps.brokerDb.query('UPDATE pm_planning.operations SET status=$2,finished_at=now() WHERE id=$1',[operation.id,status]);
  }
}

async function decide(pool,project,input,actor,env=mode){
  if(!actor)throw Error('Sign in to review diagrams.');
  const {reviewId,diagramId,decision}=input;
  if(!uuid.test(diagramId??'')||!['accept','defer','lock','unlock'].includes(decision))throw Error('Invalid diagram review decision.');
  return projectTransaction(pool,async db=>{
    const review=await lockedReview(db,project,reviewId,env);
    if(decision==='lock'||decision==='unlock'){
      if(review.state==='approved')throw Error('Finish the approved publication before changing the lock.');
      const target=decision==='lock'?['locked','human']:[review.state==='review'&&review.candidates.some(item=>item.id===diagramId)?'proposed':'stale','agent'];
      const result=await db.query(`UPDATE pm_planning.diagram_registry SET status=$4,ownership=$5
        WHERE diagram_id=$1 AND project_id=$2 AND document_key=$3 AND ownership<>$5
        AND status NOT IN ('approved','superseded')`,[diagramId,project,review.documentId,...target]);
      if(review.state==='review'&&result.rowCount){
        review.decisions[diagramId]='defer';
        await save(db,reviewId,review);
      }
      return;
    }
    if(review.state!=='review'||!review.candidates.some(x=>x.id===diagramId))throw Error('This diagram is no longer awaiting review.');
    if(review.decisions[diagramId]===decision)return;
    review.decisions[diagramId]=decision;
    await save(db,reviewId,review);
  });
}

async function approval(pool,project,{reviewId,reviewHash},actor,{env=mode,outline:call=outline(project)}={}){
  if(!actor)throw Error('Sign in to approve diagrams.');
  const collectionId=collection(project);
  return projectTransaction(pool,async db=>{
    const record=await lockedReview(db,project.id,reviewId,env);
    if(record.state!=='review'){
      if(['approved','published'].includes(record.state)&&record.reviewHash===reviewHash)return record;
      throw Error('The diagram review is no longer current.');
    }
    const expected=hash([record.baseHash,record.patches,record.decisions]);
    if(reviewHash!==expected)throw Error('Reload the exact diagram review before approval.');
    if(record.collectionId!==collectionId)throw Error('The diagram review collection changed.');
    const live=await read(call,record.documentId,collectionId);
    if(live.revision!==record.outlineRevision||digest(documentText(live.text))!==record.baseHash)
      throw Error('Outline changed before approval. Prepare a new review.');
    const ids=record.candidates.filter(x=>record.decisions[x.id]==='accept').map(x=>x.id);
    if(!ids.length||record.candidates.some(x=>!record.decisions[x.id]))throw Error('Accept or defer every proposed diagram before approving.');
    if(record.candidates.some(x=>x.type==='gantt'&&ids.includes(x.id))&&
      (env.AUTO_PM_DIAGRAM_GANTT!=='1'||await executionStarted(db,project.id)))
      throw Error('OpenProject execution now owns the roadmap timeline or Gantt is disabled.');
    const {desired,steps}=applyAccepted(live.text,applyEdits(live.text,record.patches),ids);
    record.approved={actor,hash:digest(documentText(desired)),desired,ids,steps,
      gantt:record.candidates.some(x=>x.type==='gantt'&&ids.includes(x.id))};
    record.reviewHash=expected;
    record.state='approved';
    await db.query(`UPDATE pm_planning.diagram_registry SET status='approved'
      WHERE project_id=$1 AND document_key=$2 AND diagram_id=ANY($3::uuid[]) AND ownership='agent' AND status='proposed'`,
    [project.id,record.documentId,ids]);
    await save(db,reviewId,record);
    return record;
  });
}

async function publish(pool,project,reviewId,{env=mode,outline:call=outline(project)}={}){
  return projectTransaction(pool,async db=>{
    const record=await lockedReview(db,project.id,reviewId,env);
    if(record.state==='published')return record;
    if(record.state!=='approved'||record.collectionId!==collection(project)||digest(documentText(record.approved.desired))!==record.approved.hash)
      throw Error('An exact current document approval is required.');
    const current=()=>read(call,record.documentId,record.collectionId);
    let live=await current(),liveHash=digest(documentText(live.text));
    const conflict=async()=>{
      record.state='conflict';
      await db.query(`UPDATE pm_planning.diagram_registry SET status='conflict' WHERE project_id=$1
        AND document_key=$2 AND diagram_id=ANY($3::uuid[]) AND ownership='agent' AND status='approved'`,
      [project.id,record.documentId,record.approved.ids]);
      await save(db,reviewId,record);
      return record;
    };
    if(record.approved.gantt&&(env.AUTO_PM_DIAGRAM_GANTT!=='1'||await executionStarted(db,project.id)))return conflict();
    if(liveHash!==record.approved.hash){
      if(liveHash===record.baseHash&&live.revision!==record.outlineRevision)return conflict();
      const steps=record.approved.steps;
      const start=steps.findIndex(step=>step.before===liveHash);
      if(start<0)return conflict();
      for(const step of steps.slice(start)){
        if(liveHash!==step.before)return conflict();
        try{
          await call('documents.update',{id:live.id,text:step.replacement,editMode:'patch',
            findText:step.findText,lastRevision:live.revision});
        }catch(error){
          live=await current();
          if(digest(documentText(live.text))!==step.after){
            if(error.status!==409)throw error;
            return conflict();
          }
        }
        live=await current();
        liveHash=digest(documentText(live.text));
        if(liveHash!==step.after)throw Error('Outline read-back differs from the approved patch.');
      }
    }
    if(liveHash!==record.approved.hash)throw Error('Outline read-back differs from the approved document.');
    const blocks=snapshot(live.text).blocks;
    for(const id of record.approved.ids){
      const block=blocks.get(id);
      await db.query(`UPDATE pm_planning.diagram_registry SET status=$4,published_mermaid_hash=$5,published_revision=$6,source_snapshot_ref=$7
        WHERE project_id=$1 AND document_key=$2 AND diagram_id=$3 AND status='approved' AND ownership='agent'`,
      [project.id,record.documentId,id,block?'published':'stale',block?.hash??null,String(live.revision),'operation:'+reviewId]);
    }
    record.state='published';
    record.receipt={documentId:live.id,outlineRevision:live.revision,hash:record.approved.hash};
    await save(db,reviewId,record);
    return record;
  });
}

async function reconcile(db,project,{env=mode,outline:call}={}){
  const ids=selected(project.id,env);
  if(!available(project,env))return [];
  await supersedeGantt(db,project.id,env);
  const collectionId=collection(project);
  call??=outline(project);
  const {rows}=await db.query(`SELECT * FROM pm_planning.diagram_registry WHERE project_id=$1
    AND ($2::text[] IS NULL OR document_key=ANY($2::text[])) AND published_mermaid_hash IS NOT NULL AND status<>'superseded' ORDER BY diagram_id`,[project.id,projectWide(project.id,env)?null:ids]);
  const findings=[];
  for(const id of [...new Set(rows.map(r=>r.document_key))]){
    const live=await read(call,id,collectionId);
    const doc=snapshot(live.text);
    for(const row of rows.filter(r=>r.document_key===id)){
      const block=doc.blocks.get(row.diagram_id);
      if(!block||block.hash!==row.published_mermaid_hash||doc.duplicates.has(row.diagram_id)){
        const kind=block||doc.sections.some(s=>s.heading===row.section_heading)?'conflict':'orphaned';
        findings.push({diagramId:row.diagram_id,documentId:id,type:'diagram_'+kind,reason:block?'Published diagram has drifted.':'Published diagram marker was removed.',
          section:row.section_heading,locked:row.ownership==='human'});
        if(row.ownership==='agent'&&row.status!==kind)await db.query(`UPDATE pm_planning.diagram_registry
          SET status=$3,last_checked_at=now() WHERE project_id=$1 AND diagram_id=$2 AND status=$4`,[project.id,row.diagram_id,kind,row.status]);
      }
    }
  }
  return findings;
}

module.exports={selected,configured,available,covers,publishedProjectDocuments,list,prepare,publishedDiagrams,publishedSource,changeType,decide,approval,publish,reconcile,supersedeGantt};
