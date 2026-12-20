const epicStructureProgress=new Map();
const {outlineClient,linkedDevelopmentPlan,publishPlan}=require('./planning-outline.cjs');
const {inventory}=require('./adoption.cjs');
const {readPlan}=require('./planning-slice.cjs');
const {profile,local}=require('./connections.cjs');
const {randomUUID}=require('node:crypto');
const {hash,transaction,lockProjectMode,assertMode}=require('./planning-modes.cjs');
const {approvedSources}=require('./reconciliation.cjs');
const {enqueue}=require('./planning-outbox.cjs');

const outline=featureId=>outlineClient({featureId});
const tracker=featureId=>require('./project-tracker.cjs').reader({featureId});
const writer=featureId=>require('./planning-effects.cjs').trackerClient({request:require('./project-tracker.cjs').client({featureId})});

async function featureInventory(pool,projectId,destination){
  const scope=require('./feature-tracker-scope.cjs');
  const binding=await scope.parentBinding(pool,projectId);
  if(binding&&binding.trackerProjectId!==destination)throw Error('Planning destination no longer matches the Feature.');
  return scope.filterInventory(pool,projectId,await inventory(tracker(projectId),destination));
}

async function sourceForEpic(pool,scope){
  const {rows:[epic]}=await pool.query(`SELECT * FROM pm_planning.epics WHERE id=$1 AND project_id=$2 AND state='active'`,
  [scope.epicId,scope.projectId]);
  if(!epic)throw Error('Unknown approved Epic');
  if(process.env.AUTO_PM_EPIC_STRUCTURE==='1')return require('./epic-structure.cjs').sourceForBinding(pool,epic);
  return linkedDevelopmentPlan(outline(scope.projectId),{planId:epic.dev_plan_page_id,collectionId:epic.dev_plan_collection_id,
    sourceUrl:epic.source_page_url,planUrl:epic.dev_plan_url,initiativeKey:epic.initiative_key});
}

async function publishCurrent(pool,scope,body){
  if(!body.collectionId||!body.documentId){
    const {rows:[binding]}=await pool.query(`SELECT collection_id,outline_doc_id FROM pm_planning.publications
      WHERE project_id=$1 AND epic_id=$2`,[scope.projectId,scope.epicId]);
    const collectionId=body.collectionId??binding?.collection_id??process.env.OUTLINE_STORY_PLANS_COLLECTION_ID;
    if(!collectionId)return {state:'needs_binding'};
    body={...body,collectionId,documentId:body.documentId??binding?.outline_doc_id};
  }
  const plan=await readPlan(pool,scope);
  if(!plan)throw Error('No story plan to publish');
  const {rows:[epic]}=await pool.query('SELECT tracker_project_id FROM pm_planning.epics WHERE id=$1 AND project_id=$2',
    [scope.epicId,scope.projectId]);
  const records=await featureInventory(pool,scope.projectId,Number(epic.tracker_project_id));
  const byId=new Map(records.map(row=>[row.id,row]));
  const trackerByKey=new Map();
  for(const item of plan.items){
    const row=byId.get(Number(item.trackerWorkPackageId));
    if(row)trackerByKey.set(item.key,{id:row.id,title:row.subject,status:row._links?.status?.title});
  }
  const url=new URL('/#project/'+scope.projectId+'/work-packages',process.env.WORKSPACE_REVIEW_URL||'http://localhost:8780');
  return publishPlan(pool,scope,{collectionId:body.collectionId,documentId:body.documentId,
    reviewUrl:url.href,trackerByKey},outline(scope.projectId));
}

async function refreshDevelopmentPlan(pool,projectId,{epicId,expectedHash,epoch,actor}){
  const scope={projectId,epicId};
  const source=await sourceForEpic(pool,scope);
  const db=await pool.connect();
  try{return await transaction(db,async()=>{
    assertMode(await lockProjectMode(db,projectId),'incremental',epoch);
    const {rows:[epic]}=await db.query('SELECT * FROM pm_planning.epics WHERE id=$1 AND project_id=$2 FOR UPDATE',[epicId,projectId]);
    if(!epic||epic.state!=='active'||epic.dev_plan_hash!==expectedHash||source.id!==epic.dev_plan_page_id||
      source.url!==epic.dev_plan_url||!actor)throw Error('The reviewed development plan binding changed');
    const {rows:[project]}=await db.query('SELECT content FROM pm_workspace.features WHERE id=$1',[projectId]);
    const approved=approvedSources(project).find(row=>row.id===epic.source_page_id);
    const {rows:[mapping]}=await db.query(`SELECT proposal FROM pm_planning.doc_epic_map
      WHERE project_id=$1 AND source_page_id=$2 AND initiative_key=$3 AND epic_id=$4`,
    [projectId,epic.source_page_id,epic.initiative_key,epicId]);
    const generated=mapping?.proposal?.plan;
    if(!approved||(!approved.text.includes(source.url)&&
      !(generated?.generated===true&&generated.id===source.id&&generated.url===source.url)))
      throw Error('Approved source no longer links this development plan');
    const id=randomUUID(),key=projectId+':refresh-source:'+epicId+':'+source.hash+':'+source.revision;
    const result={epicId,hash:source.hash,revision:source.revision};
    const existing=await db.query(`INSERT INTO pm_planning.operations(id,project_id,kind,idempotency_key,request_hash,status,
      max_attempts,mode_epoch,result_ref,finished_at) VALUES ($1,$2,'refresh_development_plan',$3,$4,'succeeded',1,$5,$6,now())
      ON CONFLICT DO NOTHING`,[id,projectId,key,hash({actor,expectedHash,result}),epoch,result]);
    if(!existing.rowCount)return result;
    await db.query('UPDATE pm_planning.epics SET dev_plan_hash=$2,dev_plan_revision=$3,updated_at=now() WHERE id=$1',
      [epicId,source.hash,source.revision]);
    await db.query(`INSERT INTO pm_planning.audit_log(project_id,operation_id,actor_kind,actor_id,action,entity_type,entity_id,before,after)
      VALUES ($1,$2,'user',$3,'refresh_development_plan','epic',$4,$5,$6)`,
    [projectId,id,actor,epicId,{hash:expectedHash},result]);
    return result;
  });}finally{db.release();}
}

async function trackerReconSources(pool,projectId){
  const {rows:[mode]}=await pool.query('SELECT tracker_project_id FROM pm_planning.project_modes WHERE project_id=$1',[projectId]);
  if(!mode?.tracker_project_id)return [];
  const {rows:links}=await pool.query(`SELECT tracker_wp_id,'epic' AS kind,state FROM pm_planning.epics WHERE project_id=$1 AND tracker_wp_id IS NOT NULL
    UNION ALL SELECT tracker_wp_id,'story',state FROM pm_planning.stories WHERE project_id=$1 AND tracker_wp_id IS NOT NULL`,[projectId]);
  const byId=new Map(links.map(row=>[Number(row.tracker_wp_id),row]));
  const rows=await featureInventory(pool,projectId,Number(mode.tracker_project_id));
  return rows.filter(row=>byId.has(row.id)&&row.description?.raw?.trim()).map(row=>{
    const link=byId.get(row.id),description=row.description.raw;
    return {id:String(row.id),type:link.kind,text:row.subject+'\n'+description,
      url:'/work_packages/'+row.id,updatedAt:row.updatedAt??null,approvalStatus:link.state,revision:row.lockVersion};
  });
}

async function refreshTrackerRevisions(pool,scope,actor){
  const lookup=db=>db.query('SELECT tracker_project_id,tracker_wp_id,story_type_id FROM pm_planning.epics WHERE id=$1 AND project_id=$2',
    [scope.epicId,scope.projectId]).then(result=>result.rows[0]);
  const epic=await lookup(pool);
  if(!epic?.tracker_wp_id)throw Error('Unknown tracker Epic');
  const rows=await featureInventory(pool,scope.projectId,Number(epic.tracker_project_id));
  const byId=new Map(rows.map(row=>[row.id,row]));
  const db=await pool.connect();
  try{return await transaction(db,async()=>{
    await lockProjectMode(db,scope.projectId);
    if(hash(await lookup(db))!==hash(epic))throw Error('Tracker binding changed during refresh');
    const {rows:stories}=await db.query(`SELECT id,story_key,tracker_wp_id,tracker_lock_version FROM pm_planning.stories
      WHERE project_id=$1 AND epic_id=$2 AND state='created' FOR UPDATE`,[scope.projectId,scope.epicId]);
    const updated=[];
    for(const story of stories){
      const wp=byId.get(Number(story.tracker_wp_id));
      const related=link=>Number(wp?._links?.[link]?.href?.split('/').at(-1));
      if(!wp||related('parent')!==Number(epic.tracker_wp_id)||related('type')!==Number(epic.story_type_id)||
         wp.lockVersion<Number(story.tracker_lock_version))throw Error('Tracker scope or revision changed unexpectedly');
      if(wp.lockVersion===Number(story.tracker_lock_version))continue;
      const sent=await db.query(`SELECT 1 FROM pm_planning.write_intents WHERE story_id=$1 AND target='tracker_patch'
        AND state IN ('sending','uncertain')`,[story.id]);
      if(sent.rowCount)throw Error('Reconcile the outstanding tracker patch first');
      await db.query('UPDATE pm_planning.stories SET tracker_lock_version=$2,updated_at=now() WHERE id=$1',[story.id,wp.lockVersion]);
      updated.push({key:story.story_key,version:wp.lockVersion,title:wp.subject});
    }
    if(updated.length){
      const id=randomUUID();
      await db.query(`INSERT INTO pm_planning.operations(id,project_id,kind,idempotency_key,request_hash,status,max_attempts,result_ref,finished_at)
        VALUES ($1,$2,'refresh_tracker_revision',$3,$4,'succeeded',1,$5,now())`,
      [id,scope.projectId,scope.projectId+':refresh-tracker:'+id,hash(updated),{updated}]);
      await db.query(`INSERT INTO pm_planning.audit_log(project_id,operation_id,actor_kind,actor_id,action,entity_type,entity_id,after)
        VALUES ($1,$2,'user',$3,'refresh_tracker_revision','epic',$4,$5)`,[scope.projectId,id,actor,scope.epicId,{updated}]);
    }
    return {updated};
  });}finally{db.release();}
}

async function observeTrackerEvent(pool,{project_id,work_package_id,lock_version}){
  if(![project_id,work_package_id].every(id=>Number.isSafeInteger(id)&&id>0)||
    !Number.isSafeInteger(lock_version)||lock_version<0)throw Error('Invalid tracker observation');
  const {rows}=await pool.query(`SELECT s.project_id,s.epic_id,s.tracker_lock_version FROM pm_planning.stories s
    JOIN pm_planning.epics e ON e.id=s.epic_id JOIN pm_planning.project_modes m ON m.project_id=s.project_id
    WHERE s.tracker_wp_id=$1 AND e.tracker_project_id=$2 AND m.tracker_project_id=$2
      AND m.mode='incremental' AND s.state='created'`,[work_package_id,project_id]);
  if(rows.length>1)throw Error('Tracker story scope is ambiguous');
  const story=rows[0];
  if(!story||Number(story.tracker_lock_version)>=lock_version)return {updated:[]};
  return refreshTrackerRevisions(pool,{projectId:story.project_id,epicId:story.epic_id},'verified-n8n-observation');
}

const epicDraftBatches=new Map();

async function logEpicModelPause(pool,projectId,actor,action,error,details){
  try{
    await pool.query('INSERT INTO pm_workspace.events(project,actor,action,detail) VALUES($1,$2,$3,$4)',
      [projectId,actor,action,{...details,reason:error.message,code:error.code}]);
  }catch(logError){
    console.error('Could not record Epic model pause:',logError.message);
  }
}

async function runEpicDraftBatch(batch,epics,pool,projectId,epoch,actor){
  try{
    const rows=await epics.listProposals(pool,projectId);
    const drafts=rows.filter(row=>!row.epic_id&&['in_review','waiting_for_dev_plan'].includes(row.status)&&
      epics.needsDevelopmentPlan(row.proposal));
    batch.total=drafts.length;
    if(!drafts.length)return;
    const client=outline(projectId);
    for(const row of drafts){
      batch.current=row.proposal.title;
      try{
        await epics.clarifyEpic(pool,projectId,{
          sourceId:row.source_page_id,initiativeKey:row.initiative_key,proposalHash:row.proposalHash,
          epoch,actor,autoComplete:true,
        },client);
        batch.completed++;
      }catch(error){
        if(error.code==='MODEL_LANE_QUARANTINED'){
          batch.blocked='The local Ollama model lane is quarantined.';
          await logEpicModelPause(pool,projectId,actor,'Epic auto-completion paused',error,{
            title:row.proposal.title,completed:batch.completed,remaining:batch.total-batch.completed-batch.failed,
          });
          break;
        }
        batch.failed++;
        batch.lastFailure=row.proposal.title+': '+error.message;
      }
    }
  }catch(error){
    batch.error=error.message;
  }finally{
    batch.current=null;
    batch.running=false;
  }
}

async function projectAction(pool,projectId,action,body,actor,{beforeSave}={}){
  const epics=require('./epic-lifecycle.cjs');
  const recon=require('./recon-store.cjs');
  const effects=require('./planning-effects.cjs');
  const batch=epicDraftBatches.get(projectId);
  if(batch?.running&&['clear-epic-reviews','record-epic-scan','classify-epics','clarify-epic','decide-epic','deliver-epic','approve-epic'].includes(action))
    throw Error('Wait for Epic auto-completion to finish.');
  switch(action){
    case 'sync-epic-structure':{
      const {syncStructure}=require('./epic-structure-sync.cjs');
      const call=body.dryRun===false?
        writer(projectId):null;
      return syncStructure(pool,projectId,body,actor,body.dryRun===false?tracker(projectId):null,call);
    }
    case 'decide-epic-merge':return require('./epic-structure.cjs').decideMerge(pool,projectId,body,actor);
    case 'epic-merge-history':return require('./epic-merge-history.cjs').mergeHistory(pool,projectId,body.epicId);
    case 'preview-epic-cleanup':return require('./epic-cleanup.cjs').previewCleanup(pool,projectId,tracker(projectId));
    case 'execute-epic-cleanup':{
      if(process.env.AUTO_PM_EPIC_CLEANUP_WRITE!=='1')throw Error('Approved Epic cleanup execution is disabled.');
      return require('./epic-cleanup.cjs').executeCleanup(pool,projectId,body,actor,tracker(projectId),
        writer(projectId));
    }
    case 'approve-epic-structure':return require('./epic-structure.cjs').approveStructure(pool,projectId,body.revision,actor);
    case 'saved-epic-structure':return require('./epic-structure.cjs').savedStructure(pool,projectId);
    case 'preview-epic-structure':{
      const progressKey=JSON.stringify([projectId,actor]);
      const run={detail:'Preparing Epic planning inputs',startedAt:Date.now()};
      epicStructureProgress.set(progressKey,run);
      try{
        if(body.refreshRegistry!==false)await require('./epic-registry.cjs').syncEpics(pool,projectId,tracker(projectId),{dryRun:false});
        return await require('./epic-structure.cjs').previewStructure(pool,projectId,body,{beforeSave,progress:(detail,counts,stages)=>{
          run.detail=detail;
          run.counts=counts;
          run.stages=stages;
        }});
      }catch(error){
        if(error.code==='OLLAMA_TOKEN_REPEAT')
          await logEpicModelPause(pool,projectId,actor,'Epic proposal generation stopped',error);
        throw error;
      }finally{
        if(epicStructureProgress.get(progressKey)===run)epicStructureProgress.delete(progressKey);
      }
    }
    case 'sync-requirements':return require('./requirement-registry.cjs').syncRequirements(pool,projectId);
    case 'sync-epic-registry':return require('./epic-registry.cjs').syncEpics(pool,projectId,tracker(projectId),body);
    case 'epic-proposals':return epics.listProposals(pool,projectId);
    case 'epic-draft-status':return batch??null;
    case 'epic-draft-batch':{
      if(batch?.running)return batch;
      const next={running:true,total:null,completed:0,failed:0,current:null};
      epicDraftBatches.set(projectId,next);
      void runEpicDraftBatch(next,epics,pool,projectId,body.epoch,actor);
      return next;
    }
    case 'epic-scan-sources':return epics.listScanSources(pool,projectId);
    case 'clear-epic-reviews':{
      const reset=await epics.clearEpicReviews(pool,projectId,{...body,actor});
      if(epicDraftBatches.get(projectId)===batch)epicDraftBatches.delete(projectId);
      return reset;
    }
    case 'record-epic-scan':return epics.recordEpicScan(pool,projectId,{...body,actor},outline(projectId));
    case 'classify-epics':{
      try{
        return await epics.classifyPage(pool,projectId,body,outline(projectId));
      }catch(error){
        if(error.code==='MODEL_LANE_QUARANTINED')
          await logEpicModelPause(pool,projectId,actor,'Epic documentation scan paused',error,{sourceId:body.sourceId});
        if(error.code==='OLLAMA_TOKEN_REPEAT')
          await logEpicModelPause(pool,projectId,actor,'Initiative proposal generation stopped',error,{sourceId:body.sourceId});
        throw error;
      }
    }
    case 'clarify-epic':return epics.clarifyEpic(pool,projectId,{...body,actor},outline(projectId));
    case 'decide-epic':return epics.decideEpicProposal(pool,projectId,{...body,actor},outline(projectId));
    case 'deliver-epic':{
      if(process.env.AUTO_PM_EPIC_STRUCTURE==='1')throw Error('Deliver Epics using approved structure synchronization.');
      if(process.env.AUTO_PM_PLANNING_MULTI_PROJECT!=='1')return local.run(await profile(pool,projectId),
        ()=>epics.deliverEpic(pool,projectId,body.intentId,tracker(projectId)));
      const {scope,tracker:client}=require('./planning-setup.cjs');
      const bound=await scope(pool,projectId,{incremental:true});
      if(!bound)throw Error('Confirm the Workspace planning destination');
      const types=await require('./project-types.cjs').binding(pool,projectId);
      return epics.deliverEpic(pool,projectId,body.intentId,tracker(projectId),payload=>{
        if(payload.project_id!==bound.trackerProjectId||payload.type_id!==types.epic)
          throw Error('Epic intent is outside the bound OpenProject destination');
        return client({featureId:projectId})('POST','/api/v3/projects/'+bound.trackerProjectId+'/work_packages',{
          subject:payload.subject,description:{format:'markdown',raw:payload.description},_links:{type:{href:'/api/v3/types/'+types.epic}},
        });
      });
    }
    case 'approve-epic':return epics.approveEpic(pool,projectId,{...body,actor},outline(projectId),tracker(projectId));
    case 'generate-plan':{
      if(process.env.AUTO_PM_MODEL_BROKER!=='1')throw Error('The model broker must be enabled');
      const scope={projectId,epicId:body.epicId};
      const source=await sourceForEpic(pool,scope);
      return require('./planning-slice.cjs').generatePlan(pool,scope,{...body,actor,developmentPlan:source});
    }
    case 'story-changes':return effects.listChanges(pool,{projectId,epicId:body.epicId});
    case 'propose-change':return effects.proposeChange(pool,{projectId,epicId:body.epicId},{...body,actor});
    case 'decide-change':return effects.decideChange(pool,{projectId,epicId:body.epicId},{...body,actor});
    case 'withdraw-change':return effects.withdrawUnsentChange(pool,{projectId,epicId:body.epicId},{...body,actor});
    case 'deliver-effect':return effects.deliverEffect(pool,projectId,body.intentId,
      writer(projectId));
    case 'refresh-tracker-revisions':{
      const {rows:[feature]}=await pool.query('SELECT content FROM pm_workspace.features WHERE id=$1',[projectId]);
      const saved=feature?.content?.integrationTracker?.connectionId;
      if(saved&&body.integrationConnectionId&&saved!==body.integrationConnectionId)
        throw Error('Refresh through the Feature’s published tracker connection.');
      if(saved||body.integrationConnectionId)
        return require('./integrations/index.cjs').nativeOperation(projectId,saved||body.integrationConnectionId,'listWork',{});
      return refreshTrackerRevisions(pool,{projectId,epicId:body.epicId},actor);
    }
    case 'refresh-development-plan':return refreshDevelopmentPlan(pool,projectId,{...body,actor});
    case 'reconcile-legacy':return require('./planning-modes.cjs').reconcileLegacy(pool,projectId,body.intentId,async(target,payload)=>{
      if(target==='tracker_project'){
        const client=writer(projectId);
        const row=await client('GET','/api/v3/projects/'+payload.identifier);
        return row.identifier===payload.identifier?row:null;
      }
      const rows=await inventory(tracker(projectId),payload.project_id);
      const idOf=(row,key)=>Number(row._links?.[key]?.href?.split('/').at(-1));
      const candidates=rows.filter(row=>row.subject===payload.subject&&idOf(row,'type')===payload.type_id&&
        (idOf(row,'parent')||null)===(payload.parent_id??null)&&row.description?.raw===payload.description);
      if(candidates.length>1)throw Error('Multiple legacy tracker receipts match');
      return candidates[0];
    });
    case 'audit-review':return require('./audit-review/store.cjs').command(pool,projectId,actor,body);
    case 'recon':{
      const result=await recon.runRecon(pool,projectId,{key:body.key,actor,additionalSources:await trackerReconSources(pool,projectId)});
      const diagrams=require('./diagram-lifecycle.cjs');
      if(!diagrams.configured(projectId))return result;
      const {rows:[project]}=await pool.query('SELECT id,content FROM pm_workspace.features WHERE id=$1',[projectId]);
      return {...result,diagramFindings:await diagrams.reconcile(pool,project)};
    }
    case 'recon-followups':return recon.listReconFollowups(pool,projectId);
    case 'review-recon-followup':return recon.approveReconFollowup(pool,projectId,{...body,actor});
    case 'recon-decision':return recon.decideRecon(pool,projectId,{...body,actor});
    default:throw Error('Unsupported lifecycle action');
  }
}
module.exports={trackerReconSources,sourceForEpic,publishCurrent,projectAction,observeTrackerEvent};

module.exports.epicStructureProgress=(projectId,actor)=>epicStructureProgress.get(JSON.stringify([projectId,actor]));
