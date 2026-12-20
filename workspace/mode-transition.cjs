const {randomUUID}=require('node:crypto');
const {hash,transaction,lockProjectMode}=require('./planning-modes.cjs');
const {previewAdoption}=require('./adoption.cjs');

async function useClient(pool,action){
  const db=await pool.connect();
  try{return await action(db);}finally{db.release();}
}

function validateSelection(preview,selection){
  const pending=new Set(preview.ambiguous.map(row=>row.workPackageId));
  if(!Array.isArray(selection.excluded)||selection.excluded.length!==pending.size||
     new Set(selection.excluded).size!==pending.size||selection.excluded.some(id=>!pending.has(id)))
    throw Error('Explicitly exclude every unresolved tracker identity before committing');
}

async function switchMode(pool,projectId,{action,target,epoch,previewHash,excluded=[],actor,key},read){
  if(!['review','commit','cancel'].includes(action)||!['legacy_backlog','incremental'].includes(target)||
    typeof actor!=='string'||!actor.trim()||typeof key!=='string'||!/^[\w:-]{1,100}$/.test(key))
    throw Error('Invalid mode transition request');
  if(!Array.isArray(excluded)||excluded.some(id=>!Number.isSafeInteger(id)||id<=0))throw Error('Invalid adoption exclusions');
  const identity=projectId+':mode:'+key;
  const selection={excluded:[...excluded].sort((a,b)=>a-b)};
  const digest=hash({target,epoch:String(epoch),previewHash,selection,actor});
  return useClient(pool,async db=>{
    const lookup=()=>db.query(`SELECT o.id,o.request_hash,o.result_ref,t.state FROM pm_planning.operations o
      JOIN pm_planning.mode_transitions t ON t.id=o.id WHERE o.idempotency_key=$1`,[identity]).then(r=>r.rows[0]);
    const early=await lookup();
    if(early&&early.request_hash!==digest)throw Error('Mode transition request changed');
    if(early&&early.state!=='draining')return early.result_ref;
    const preview=action==='cancel'?null:await previewAdoption(db,projectId,read);
    if(preview&&preview.previewHash!==previewHash)throw Error('Adoption inventory changed; review a fresh preview');
    if(preview&&target==='incremental')validateSelection(preview,selection);
    return transaction(db,async()=>{
      const mode=await lockProjectMode(db,projectId);
      if((await require('./story-substitutions.cjs').records(db,projectId)).some(row=>row.phase==='applying'))throw Error('Complete or reconcile the confirmed local story substitution before changing project planning authority');
      const prior=await lookup();
      if(prior&&prior.request_hash!==digest)throw Error('Mode transition request changed');
      if(prior&&prior.state!=='draining')return prior.result_ref;
      if(mode.epoch!==String(epoch)||mode.mode===target)throw Error('Mode or epoch changed');
      const {rows:[workspace]}=await db.query('SELECT version FROM pm_workspace.features WHERE id=$1',[projectId]);
      if(preview&&workspace.version!==preview.workspaceVersion)throw Error('Workspace changed during review');
      if(action==='review'){
        if(prior)return prior.result_ref;
        if(mode.draining)throw Error('Another mode review is already draining');
        const id=randomUUID(),result={id,state:'draining',previewHash,epoch:mode.epoch};
        await db.query(`INSERT INTO pm_planning.operations(id,project_id,kind,idempotency_key,request_hash,status,max_attempts,mode_epoch,result_ref)
          VALUES ($1,$2,'mode_transition',$3,$4,'queued',1,$5,$6)`,[id,projectId,identity,digest,mode.epoch,result]);
        await db.query(`INSERT INTO pm_planning.mode_transitions
          (id,project_id,from_mode,to_mode,expected_epoch,state,inventory_hash,selection,requested_by)
          VALUES ($1,$2,$3,$4,$5,'draining',$6,$7,$8)`,
        [id,projectId,mode.mode,target,mode.epoch,previewHash,selection,actor]);
        await db.query('UPDATE pm_planning.project_modes SET draining=true WHERE project_id=$1',[projectId]);
        return result;
      }
      if(!prior||!mode.draining)throw Error('Review and drain the project before deciding');
      if(action==='cancel'){
        await db.query('UPDATE pm_planning.project_modes SET draining=false WHERE project_id=$1',[projectId]);
        return finish(db,projectId,prior.id,actor,'cancelled',{mode:mode.mode,epoch:mode.epoch});
      }
      const {rows:[pending]}=await db.query(`SELECT EXISTS(SELECT 1 FROM pm_planning.write_intents
        WHERE project_id=$1 AND state IN ('reserved','sending','uncertain','retryable')) AS blocked`,[projectId]);
      if(pending.blocked)throw Error('Reconcile outstanding write intents before switching mode');
      if(target==='legacy_backlog'){
        const {rows:[used]}=await db.query(`SELECT EXISTS (SELECT 1 FROM pm_planning.story_approvals WHERE project_id=$1)
          OR EXISTS (SELECT 1 FROM pm_planning.write_intents WHERE project_id=$1 AND publisher='incremental' AND state='confirmed') AS blocked`,[projectId]);
        if(used.blocked)throw Error('Project already has incremental approvals or tracker effects');
      }
      const adopted=target==='incremental'?await register(db,preview,prior.id,actor):[];
      const next=String(BigInt(mode.epoch)+1n);
      await db.query(`UPDATE pm_planning.project_modes SET mode=$2,epoch=$3,draining=false,changed_at=now(),changed_by=$4,
        tracker_project_id=$5,tracker_instance=coalesce(tracker_instance,'local-openproject') WHERE project_id=$1`,
      [projectId,target,next,actor,preview.trackerProject]);
      return finish(db,projectId,prior.id,actor,'committed',{mode:target,epoch:next,adopted,excluded:selection.excluded});
    });
  });
}

async function audit(db,projectId,id,actor,action,type,entity,value){
  await db.query(`INSERT INTO pm_planning.audit_log(project_id,operation_id,actor_kind,actor_id,action,entity_type,entity_id,after)
    VALUES ($1,$2,'user',$3,$4,$5,$6,$7)`,[projectId,id,actor,action,type,String(entity),value]);
}
async function finish(db,projectId,id,actor,state,value){
  const result={id,state,...value};
  await db.query('UPDATE pm_planning.mode_transitions SET state=$2,finished_at=now() WHERE id=$1',[id,state]);
  await db.query("UPDATE pm_planning.operations SET status='succeeded',result_ref=$2,finished_at=now() WHERE id=$1",[id,result]);
  await audit(db,projectId,id,actor,'mode_'+state,'project',projectId,result);
  return result;
}

async function register(db,preview,operation,actor){
  const project=preview.projectId,adopted=[],epics=new Map();
  for(const row of preview.ambiguous){
    const recorded=await db.query(`INSERT INTO pm_planning.adoption_exclusions
      VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING`,[project,preview.trackerProject,row.workPackageId,operation,row.reason]);
    if(recorded.rowCount)await audit(db,project,operation,actor,'exclude_adoption','work_package',row.workPackageId,row);
  }
  for(const row of preview.verified.filter(item=>item.type==='epic')){
    let id=row.id,key=row.key;
    if(!id){
      const {rows:[counter]}=await db.query(`UPDATE pm_planning.project_modes SET next_epic_no=greatest(next_epic_no,
        (SELECT coalesce(max(epic_no),0)+1 FROM pm_planning.epics WHERE project_id=$1))+1
        WHERE project_id=$1 RETURNING next_epic_no-1 AS number`,[project]);
      id=randomUUID();
      key=project+'-E'+counter.number;
      await db.query(`INSERT INTO pm_planning.epics(id,project_id,epic_no,epic_key,state,origin,
        tracker_wp_id,tracker_lock_version,tracker_project_id,story_type_id) VALUES ($1,$2,$3,$4,'active','tracker',$5,$6,$7,$8)`,
      [id,project,counter.number,key,row.workPackageId,row.lockVersion,preview.trackerProject,preview.types.story]);
      await audit(db,project,operation,actor,'adopt','epic',id,row);
    }
    epics.set(row.workPackageId,id);
    adopted.push({id,key,workPackageId:row.workPackageId});
  }
  for(const row of preview.verified.filter(item=>item.type==='story')){
    let id=row.id,key=row.key;
    if(!id){
      const epic=epics.get(row.parentWorkPackageId);
      if(!epic)throw Error('Adoption requires a verified Epic parent');
      const {rows:[counter]}=await db.query(`UPDATE pm_planning.epics SET next_story_no=next_story_no+1
        WHERE id=$1 AND project_id=$2 RETURNING next_story_no-1 AS number`,[epic,project]);
      id=randomUUID();
      key=row.parentWorkPackageId+'-S'+String(counter.number).padStart(3,'0');
      await db.query(`INSERT INTO pm_planning.stories(id,project_id,epic_id,number,story_key,state,origin,
        tracker_wp_id,tracker_lock_version,first_created_at,adopted_snapshot)
        VALUES ($1,$2,$3,$4,$5,'created','tracker',$6,$7,now(),$8)`,
      [id,project,epic,counter.number,key,row.workPackageId,row.lockVersion,{title:row.title,statement:row.statement||row.title}]);
      await audit(db,project,operation,actor,'adopt','story',id,row);
    }
    adopted.push({id,key,workPackageId:row.workPackageId,locked:true});
  }
  return adopted;
}
async function activeReview(pool,projectId,actor){
  const prefix=projectId+':mode:';
  const {rows:[row]}=await pool.query(`SELECT o.idempotency_key,t.to_mode,t.expected_epoch,t.inventory_hash,t.selection
    FROM pm_planning.mode_transitions t JOIN pm_planning.operations o ON o.id=t.id
    WHERE t.project_id=$1 AND t.state='draining' AND t.requested_by=$2`,[projectId,actor]);
  if(!row)return null;
  return {key:row.idempotency_key.slice(prefix.length),target:row.to_mode,epoch:row.expected_epoch,
    previewHash:row.inventory_hash,excluded:row.selection.excluded};
}
module.exports={switchMode,activeReview};
