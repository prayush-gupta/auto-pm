const {randomUUID}=require('node:crypto');
const {hash,projectTransaction,lockProjectMode,assertMode}=require('./planning-modes.cjs');
const {developmentSource,approvedStructure}=require('./epic-structure.cjs');
const {inventory}=require('./adoption.cjs');
const {rootEpics}=require('./epic-registry.cjs');
const {deliverEpic}=require('./epic-lifecycle.cjs');

const wpPath=id=>'/api/v3/work_packages/'+id;

async function verifyTestProject(call,id){
  if(!Number.isSafeInteger(id)||id<=0)throw Error('Confirm a bound OpenProject project.');
  const row=await call('GET','/api/v3/projects/'+id);
  if(row.id!==id||row.active!==true)throw Error('Epic synchronization requires the bound active OpenProject destination.');
}

async function inspection(db,projectId,revision){
  const mode=await lockProjectMode(db,projectId);
  const row=await approvedStructure(db,projectId);
  if(row.revision!==revision||hash(row.structure.binding)!==hash({
    epoch:mode.epoch,tracker_project_id:mode.tracker_project_id,tracker_instance:mode.tracker_instance,
  }))throw Error('Approved structure or tracker binding changed. Review a fresh structure.');
  assertMode(mode,'incremental',mode.epoch);
  return {mode,structure:row.structure};
}

async function reserve(pool,projectId,revision,actor,read,call){
  return projectTransaction(pool,async db=>{
    const {mode,structure}=await inspection(db,projectId,revision);
    const trackerId=Number(mode.tracker_project_id);
    await verifyTestProject(call,trackerId);
    const types=await require('./project-types.cjs').binding(db,projectId,call);
    const rows=await require('./feature-tracker-scope.cjs').filterInventory(db,projectId,await inventory(read,trackerId));
    const byId=new Map(rootEpics(rows,types.epic).map(row=>[row.id,row]));
    const {rows:[snapshot]}=await db.query('SELECT inventory FROM pm_planning.epic_sync_snapshots WHERE project_id=$1 AND revision=$2',
      [projectId,revision]);
    const original=new Map(rootEpics(snapshot?.inventory??rows,types.epic).map(row=>[row.id,row]));
    if(!snapshot)await db.query(`INSERT INTO pm_planning.epic_sync_snapshots(project_id,revision,tracker_project_id,inventory)
      VALUES ($1,$2,$3,$4)`,[projectId,revision,trackerId,JSON.stringify(rows)]);
    const tasks=[];
    for(const group of structure.groups){
      const source=developmentSource(structure,group);
      const {rows:[binding]}=await db.query(`SELECT b.candidate_key,e.* FROM pm_planning.epic_structure_bindings b
        JOIN pm_planning.epics e ON e.project_id=b.project_id AND e.id=b.epic_id
        WHERE b.project_id=$1 AND b.candidate_key=$2`,[projectId,group.key]);
      let epic=binding;
      const existing=group.trackerId?byId.get(group.trackerId):null;
      if(group.trackerId&&!existing)throw Error('An approved existing Epic disappeared or changed type.');
      if(!epic&&group.trackerId){
        const found=await db.query('SELECT * FROM pm_planning.epics WHERE project_id=$1 AND tracker_project_id=$2 AND tracker_wp_id=$3',
          [projectId,trackerId,group.trackerId]);
        epic=found.rows[0];
      }
      if(epic&&(Number(epic.tracker_project_id)!==trackerId||group.trackerId&&Number(epic.tracker_wp_id)!==group.trackerId))
        throw Error('An approved Epic no longer matches its registered tracker binding.');
      if(epic&&!['creating','awaiting_approval','active'].includes(epic.state))
        throw Error('Resolve the registered Epic lifecycle state before synchronization.');
      if(!epic){
        const {rows:[counter]}=await db.query(`UPDATE pm_planning.project_modes SET next_epic_no=greatest(next_epic_no,
          (SELECT coalesce(max(epic_no),0)+1 FROM pm_planning.epics WHERE project_id=$1))+1 WHERE project_id=$1
          RETURNING next_epic_no-1 AS number`,[projectId]);
        epic={id:randomUUID(),epic_key:projectId+'-E'+counter.number,state:existing?'active':'creating'};
        await db.query(`INSERT INTO pm_planning.epics(id,project_id,epic_no,epic_key,state,origin,
          tracker_project_id,story_type_id,tracker_title,tracker_wp_id,tracker_lock_version)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$11,$8,$9,$10)`,
        [epic.id,projectId,counter.number,epic.epic_key,epic.state,existing?'tracker':'incremental',trackerId,
          existing?.subject??group.title,existing?.id??null,existing?.lockVersion??null,types.story]);
        if(!existing){
          const operation=randomUUID(), intentId=randomUUID(), marker='auto-pm-key:'+epic.epic_key;
          const payload={project_id:trackerId,type_id:types.epic,subject:group.title,description:require('./epic-description.cjs').summary(group)+'\n\n'+marker,marker};
          await db.query(`INSERT INTO pm_planning.operations(id,project_id,kind,idempotency_key,request_hash,status,max_attempts,mode_epoch)
            VALUES ($1,$2,'epic_structure_create',$3,$4,'queued',1,$5)`,
          [operation,projectId,projectId+':structure-create:'+group.key,hash(payload),mode.epoch]);
          await db.query(`INSERT INTO pm_planning.write_intents
            (id,operation_id,project_id,epic_id,target,action,resource_key,marker,payload,payload_hash,state,mode_epoch)
            VALUES ($1,$2,$3,$4,'tracker_epic','create',$5,$6,$7,$8,'reserved',$9)`,
          [intentId,operation,projectId,epic.id,epic.epic_key,marker,payload,hash(payload),mode.epoch]);
        }
      }
      const originalPlan={id:epic.dev_plan_page_id??null,url:epic.dev_plan_url??null,
        revision:epic.dev_plan_revision??null,hash:epic.dev_plan_hash??null};
      await db.query(`INSERT INTO pm_planning.epic_structure_bindings(project_id,candidate_key,epic_id,original_plan)
        VALUES ($1,$2,$3,$4) ON CONFLICT (project_id,epic_id) DO UPDATE SET candidate_key=excluded.candidate_key
        WHERE epic_structure_bindings.candidate_key<>excluded.candidate_key`,[projectId,group.key,epic.id,originalPlan]);
      if(epic.dev_plan_revision&&epic.dev_plan_revision!==source.revision)await db.query(`UPDATE pm_planning.story_plans
        SET needs_review=true WHERE project_id=$1 AND epic_id=$2 AND status<>'superseded'`,[projectId,epic.id]);
      await db.query(`UPDATE pm_planning.epics SET dev_plan_page_id=$3,dev_plan_url=$4,dev_plan_revision=$5,dev_plan_hash=$6
        WHERE project_id=$1 AND id=$2 AND (dev_plan_page_id,dev_plan_url,dev_plan_revision,dev_plan_hash)
        IS DISTINCT FROM ($3,$4,$5,$6)`,[projectId,epic.id,source.id,source.url,source.revision,source.hash]);
      if(existing)await db.query(`UPDATE pm_planning.epic_registry SET planning_epic_id=$4
        WHERE project_id=$1 AND tracker_project_id=$2 AND tracker_wp_id=$3 AND planning_epic_id IS DISTINCT FROM $4`,
      [projectId,trackerId,existing.id,epic.id]);
      if(epic.state==='creating'||epic.state==='awaiting_approval'){
        const {rows:[intent]}=await db.query(`SELECT id,operation_id FROM pm_planning.write_intents
          WHERE project_id=$1 AND epic_id=$2 AND target='tracker_epic' AND publisher='incremental'`,[projectId,epic.id]);
        if(!intent)throw Error('The bound Epic has an incomplete write intent.');
        tasks.push({epicId:epic.id,intent});
      }
      if(group.operation==='UPDATE'){
        const prior=original.get(existing?.id);
        const reviewed=structure.registry.find(item=>item.trackerId===group.trackerId);
        if(!prior||!reviewed||Number(reviewed.lockVersion)!==prior.lockVersion)
          throw Error('An Epic changed after planning. Refresh the registry and review it again.');
        tasks.push({epicId:epic.id,prior,group});
      }
    }
    if(tasks.length)await db.query(`INSERT INTO pm_workspace.events(project,actor,action,detail)
      SELECT $1,$2,'Synchronized Epic structure',$3 WHERE NOT EXISTS (
        SELECT 1 FROM pm_workspace.events WHERE project=$1 AND action='Synchronized Epic structure' AND detail->>'revision'=$4)`,
    [projectId,actor,{revision},revision]);
    return {tasks,trackerId};
  });
}

const raw=row=>String(row.description?.raw??'');
function trackerDescription(prior,group){
  const base=raw(prior).replace(/\n\n<!-- auto-pm-approved-scope -->\n[\s\S]*?\n<!-- \/auto-pm-approved-scope -->/g,'');
  return base+'\n\n<!-- auto-pm-approved-scope -->\n'+require('./epic-description.cjs').summary(group)+'\n<!-- /auto-pm-approved-scope -->';
}

async function syncStructure(pool,projectId,{revision,dryRun=true},actor,read,call){
  if(!actor||typeof dryRun!=='boolean'||typeof revision!=='string')throw Error('Specify an approved structure revision.');
  if(dryRun)return projectTransaction(pool,async db=>{
    const {structure}=await inspection(db,projectId,revision);
    return {dryRun:true,actions:structure.groups.map(({key,operation,trackerId})=>({key,operation,trackerId}))};
  });
  const {tasks,trackerId}=await reserve(pool,projectId,revision,actor,read,call);
  const receipts=[];
  for(const task of tasks){
    if(task.intent){
      const receipt=await deliverEpic(pool,projectId,task.intent.id,read,payload=>projectTransaction(pool,async db=>{
        await inspection(db,projectId,revision);
        await verifyTestProject(call,trackerId);
    const types=await require('./project-types.cjs').binding(db,projectId,call);
        if(payload.project_id!==trackerId||payload.type_id!==types.epic)throw Error('Epic intent is outside approved tracker scope.');
        return call('POST','/api/v3/projects/'+trackerId+'/work_packages',{
          subject:payload.subject,description:{format:'markdown',raw:payload.description},
          _links:{type:{href:'/api/v3/types/'+types.epic}},
        });
      }));
      await projectTransaction(pool,async db=>{
        await inspection(db,projectId,revision);
        await db.query("UPDATE pm_planning.epics SET state='active' WHERE project_id=$1 AND id=$2 AND state='awaiting_approval'",
          [projectId,task.epicId]);
        await db.query(`UPDATE pm_planning.operations SET status='succeeded',finished_at=now(),result_ref=$2
          WHERE id=$1 AND status='queued'`,[task.intent.operation_id,receipt]);
      });
      receipts.push(receipt);
      continue;
    }
    const {prior,group}=task;
    const description=trackerDescription(prior,group);
    await projectTransaction(pool,async db=>{
      await inspection(db,projectId,revision);
      await verifyTestProject(call,trackerId);
      const types=await require('./project-types.cjs').binding(db,projectId,call);
      await require('./feature-tracker-scope.cjs').assertOwned(db,projectId,prior.id);
      let current=rootEpics(await inventory(read,trackerId),types.epic).find(row=>row.id===prior.id);
      if(!current)throw Error('The approved tracker Epic is missing.');
      if(raw(current)!==description){
        if(current.lockVersion!==prior.lockVersion||raw(current)!==raw(prior)||current.subject!==prior.subject)
          throw Error('The approved tracker Epic changed. Refresh the registry and review it again.');
        await call('PATCH',wpPath(prior.id),{lockVersion:current.lockVersion,description:{format:'markdown',raw:description}});
        current=rootEpics(await inventory(read,trackerId),types.epic).find(row=>row.id===prior.id);
        if(!current||raw(current)!==description)throw Error('OpenProject did not confirm the approved scope update.');
      }
      await db.query(`UPDATE pm_planning.epics SET tracker_lock_version=$3 WHERE project_id=$1 AND id=$2
        AND tracker_lock_version IS DISTINCT FROM $3`,[projectId,task.epicId,current.lockVersion]);
      receipts.push({workPackageId:prior.id,lockVersion:current.lockVersion});
    });
  }
  await projectTransaction(pool,async db=>{
    await inspection(db,projectId,revision);
    await db.query(`INSERT INTO pm_workspace.events(project,actor,action,detail)
      SELECT $1,$2,'Delivered approved Epics',$3 WHERE NOT EXISTS (
        SELECT 1 FROM pm_workspace.events WHERE project=$1 AND action='Delivered approved Epics' AND detail->>'revision'=$4)`,
    [projectId,actor,{revision,receiptCount:receipts.length},revision]);
  });
  return {dryRun:false,receipts};
}

module.exports={syncStructure,verifyTestProject,trackerDescription};
