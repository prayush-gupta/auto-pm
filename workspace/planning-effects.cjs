const {fetch}=require('./http-client.cjs');
const {randomUUID}=require('node:crypto');
const {transaction,hash,lockProjectMode,assertMode}=require('./planning-modes.cjs');
const {enqueue}=require('./planning-outbox.cjs');

async function tx(pool,fn){
  const db=await pool.connect();
  try{return await transaction(db,()=>fn(db));}finally{db.release();}
}
const clean=(text,max)=>{
  if(typeof text!=='string'||!text.trim()||text.length>max)throw Error('Invalid change text');
  return text.trim();
};
const positive=value=>Number.isSafeInteger(value)&&value>0;

async function scopedStories(db,scope,keys){
  return (await db.query(`SELECT * FROM pm_planning.stories WHERE project_id=$1 AND epic_id=$2
    AND story_key=ANY($3) ORDER BY number FOR UPDATE`,[scope.projectId,scope.epicId,keys])).rows;
}
async function operation(db,project,kind,key,digest,epoch){
  const id=randomUUID(),identity=project+':'+kind+':'+key;
  const inserted=await db.query(`INSERT INTO pm_planning.operations
    (id,project_id,kind,idempotency_key,request_hash,status,max_attempts,mode_epoch)
    VALUES ($1,$2,$3,$4,$5,'queued',1,$6) ON CONFLICT DO NOTHING RETURNING id`,[id,project,kind,identity,digest,epoch]);
  if(inserted.rowCount)return {id};
  const {rows:[prior]}=await db.query('SELECT request_hash,result_ref FROM pm_planning.operations WHERE idempotency_key=$1',[identity]);
  if(prior.request_hash!==digest)throw Error('Change request identity conflicts');
  return {prior:prior.result_ref};
}
async function record(db,{operationId,projectId,actor,action,entityId,result}){
  await db.query(`UPDATE pm_planning.operations SET status='succeeded',result_ref=$2,finished_at=now() WHERE id=$1`,
  [operationId,result]);
  await db.query(`INSERT INTO pm_planning.audit_log(project_id,operation_id,actor_kind,actor_id,action,entity_type,entity_id,after)
    VALUES ($1,$2,'user',$3,$4,'change_request',$5,$6)`,[projectId,operationId,actor,action,entityId,result]);
  return result;
}

async function proposeChange(pool,scope,{kind,targetKey,sourceKey,title,statusId,replacements,rationale,actor,key,epoch},existingDb){
  if(!['rename','cancel','split','merge'].includes(kind)||!actor||typeof key!=='string'||!/^[\w:-]{1,100}$/.test(key)||
    typeof targetKey!=='string'||(kind==='merge'&&(typeof sourceKey!=='string'||sourceKey===targetKey)))
    throw Error('Invalid change request');
  const reason=clean(rationale,2000);
  if(kind!=='rename'&&!positive(statusId))throw Error('A closed tracker status is required');
  const keys=kind==='merge'?[targetKey,sourceKey]:[targetKey];
  const replacementItems=kind==='split'&&Array.isArray(replacements)?replacements.map(item=>({
    title:clean(item.title,180),statement:clean(item.statement,4000),
  })):[];
  if(kind==='split'&&(replacementItems.length<2||replacementItems.length>12))throw Error('Provide 2–12 replacement stories');
  const request={kind,keys,title:kind==='rename'||kind==='merge'?clean(title,180):null,
    statusId:kind==='rename'?null:statusId,replacements:replacementItems,reason,actor};
  const action=async db=>{
    const mode=await lockProjectMode(db,scope.projectId);
    assertMode(mode,'incremental',epoch);
    const op=await operation(db,scope.projectId,'change_propose',key,hash({...request,epicId:scope.epicId,epoch}),mode.epoch);
    if(op.prior)return op.prior;
    const stories=await scopedStories(db,scope,keys);
    const byKey=new Map(stories.map(item=>[item.story_key,item]));
    if(stories.length!==keys.length||stories.some(item=>item.state!=='created'||item.tracker_lock_version==null))
      throw Error('Changes require current created story identities and tracker revisions');
    const target=byKey.get(targetKey),source=byKey.get(sourceKey);
    const patches=[];
    if(request.title)patches.push({story:target,fields:{subject:request.title},state:'created'});
    if(request.statusId)patches.push({story:source??target,fields:{statusId:request.statusId},
      state:kind==='split'?'superseded':'cancelled'});
    const effects={replacements:request.replacements,patches:patches.map(({story,fields,state})=>({
      storyId:story.id,storyKey:story.story_key,workPackageId:Number(story.tracker_wp_id),
      version:Number(story.tracker_lock_version),fields,state,
    }))};
    await db.query(`INSERT INTO pm_planning.change_requests(id,project_id,epic_id,kind,effects,rationale,status,requested_by)
      VALUES ($1,$2,$3,$4,$5,$6,'proposed',$7)`,[op.id,scope.projectId,scope.epicId,kind,effects,reason,actor]);
    return record(db,{operationId:op.id,projectId:scope.projectId,actor,action:'propose_change',entityId:op.id,
      result:{id:op.id,status:'proposed',effects,effectsHash:hash(effects)}});
  };
  return existingDb?action(existingDb):tx(pool,action);
}

async function decideChange(pool,scope,{id,approve,effectsHash,actor,epoch}){
  if(!actor||typeof approve!=='boolean')throw Error('A signed-in change reviewer is required');
  return tx(pool,async db=>{
    const mode=await lockProjectMode(db,scope.projectId);
    assertMode(mode,'incremental',epoch);
    const {rows:[change]}=await db.query(`SELECT * FROM pm_planning.change_requests
      WHERE id=$1 AND project_id=$2 AND epic_id=$3 FOR UPDATE`,[id,scope.projectId,scope.epicId]);
    if(!change||hash(change.effects)!==effectsHash)throw Error('Change effects changed');
    const op=await operation(db,scope.projectId,'change_decide',id,hash({approve,effectsHash,actor,epoch}),mode.epoch);
    if(op.prior)return op.prior;
    if(change.status!=='proposed')throw Error('Change has already been decided');
    const result={id,status:approve?'approved':'rejected',intentIds:[]};
    if(approve){
      const stories=await scopedStories(db,scope,change.effects.patches.map(row=>row.storyKey));
      const byId=new Map(stories.map(row=>[row.id,row]));
      const {rows:[epic]}=await db.query(`SELECT tracker_project_id,tracker_wp_id,story_type_id FROM pm_planning.epics
        WHERE id=$1 AND project_id=$2`,[scope.epicId,scope.projectId]);
      for(const effect of change.effects.patches){
        const story=byId.get(effect.storyId);
        if(!story||story.state!=='created'||Number(story.tracker_wp_id)!==effect.workPackageId||Number(story.tracker_lock_version)!==effect.version)
          throw Error('Review a fresh change against the current tracker revisions');
        const intent=randomUUID();
        const payload={...effect,changeId:id,trackerProjectId:Number(epic.tracker_project_id),
          parentId:Number(epic.tracker_wp_id),typeId:Number(epic.story_type_id)};
        await db.query(`INSERT INTO pm_planning.write_intents
          (id,operation_id,project_id,epic_id,story_id,target,action,resource_key,marker,payload,payload_hash,state,mode_epoch,expected_tracker_version)
          VALUES ($1,$2,$3,$4,$5,'tracker_patch','update',$6,$6,$7,$8,'reserved',$9,$10)`,
        [intent,op.id,scope.projectId,scope.epicId,story.id,id+':'+story.id,payload,hash(payload),mode.epoch,effect.version]);
        await enqueue(db,{operationId:op.id,projectId:scope.projectId,topic:'tracker_effect',key:'tracker-effect:'+intent,
          body:{projectId:scope.projectId,intentId:intent}});
        result.intentIds.push(intent);
      }
    }
    await db.query('UPDATE pm_planning.change_requests SET status=$2,decided_by=$3,decided_at=now() WHERE id=$1',
      [id,result.status,actor]);
    return record(db,{operationId:op.id,projectId:scope.projectId,actor,action:result.status+'_change',entityId:id,result});
  });
}

async function listChanges(pool,scope){
  const {rows}=await pool.query(`SELECT id,kind,effects,rationale,status,requested_by,decided_by
    FROM pm_planning.change_requests WHERE project_id=$1 AND epic_id=$2 ORDER BY id`,[scope.projectId,scope.epicId]);
  return rows.map(row=>({...row,effectsHash:hash(row.effects)}));
}

async function registerRelations(db,{projectId,epicId,planId}){
  const {rows}=await db.query('SELECT story_id,depends_on_story_id FROM pm_planning.story_plan_dependencies WHERE plan_id=$1',[planId]);
  for(const edge of rows)await db.query(`INSERT INTO pm_planning.story_relations
    (id,project_id,epic_id,story_id,depends_on_story_id,originating_plan_id,state)
    VALUES ($1,$2,$3,$4,$5,$6,'pending') ON CONFLICT (story_id,depends_on_story_id) DO UPDATE
    SET originating_plan_id=EXCLUDED.originating_plan_id WHERE story_relations.state='pending'`,
  [randomUUID(),projectId,epicId,edge.story_id,edge.depends_on_story_id,planId]);
}

async function queueReadyRelations(db,{projectId,epicId,operationId}){
  const mode=await lockProjectMode(db,projectId);
  if(mode.mode!=='incremental'||mode.draining)return;
  const {rows}=await db.query(`SELECT r.id,r.story_id,s.tracker_wp_id AS source,d.tracker_wp_id AS destination,e.tracker_project_id,
    e.tracker_wp_id AS parent,e.story_type_id
    FROM pm_planning.story_relations r JOIN pm_planning.stories s ON s.id=r.story_id
    JOIN pm_planning.stories d ON d.id=r.depends_on_story_id JOIN pm_planning.epics e ON e.id=r.epic_id
    JOIN pm_planning.story_plans p ON p.id=r.originating_plan_id
    WHERE r.project_id=$1 AND r.epic_id=$2 AND r.state='pending' AND s.state='created' AND d.state='created'
      AND p.status='approved' FOR UPDATE OF r`,[projectId,epicId]);
  for(const row of rows){
    const payload={relationId:row.id,from:Number(row.source),to:Number(row.destination),
      trackerProjectId:Number(row.tracker_project_id),parentId:Number(row.parent),typeId:Number(row.story_type_id)};
    const id=randomUUID();
    await db.query(`INSERT INTO pm_planning.write_intents
      (id,operation_id,project_id,epic_id,story_id,target,action,resource_key,marker,payload,payload_hash,state,mode_epoch)
      VALUES ($1,$2,$3,$4,$5,'tracker_relation','link',$6,$6,$7,$8,'reserved',$9)`,
    [id,operationId,projectId,epicId,row.story_id,row.id,payload,hash(payload),mode.epoch]);
    await db.query("UPDATE pm_planning.story_relations SET state='creating',intent_id=$2 WHERE id=$1",[row.id,id]);
    await enqueue(db,{operationId,projectId,topic:'tracker_effect',key:'tracker-effect:'+id,body:{projectId,intentId:id}});
  }
}

module.exports={proposeChange,decideChange,listChanges,registerRelations,queueReadyRelations};

function trackerClient({endpoint=process.env.OPENPROJECT_URL,token,fetcher=fetch,request}){
  if(!request&&(!endpoint||!token))throw Error('Configure the local OpenProject planning writer');
  const base=request?null:new URL(endpoint);
  if(!request&&(!['http:','https:'].includes(base.protocol)||!['localhost','127.0.0.1','[::1]','openproject','psimrace','host.docker.internal'].includes(base.hostname)||
     base.username||base.password||base.pathname!=='/'||base.search||base.hash))
    throw Error('Planning writes require an explicitly bound local tracker');
  return async(method,path,body)=>{
    const projectLookup=method==='GET'&&/^\/api\/v3\/(?:projects|workspaces)\/[a-z0-9-]{1,100}$/.test(path);
    const epicCreate=method==='POST'&&/^\/api\/v3\/(?:projects|workspaces)\/\d+\/work_packages$/.test(path);
    if(!projectLookup&&!epicCreate&&(!['GET','POST','PATCH'].includes(method)||!/^\/api\/v3\/(work_packages|statuses)\/\d+(?:\/relations)?$/.test(path)))
      throw Error('Invalid planning tracker action');
    const relationParent=method==='GET'&&/^\/api\/v3\/work_packages\/(\d+)\/relations$/.exec(path);
    const target=relationParent?'/api/v3/relations?'+new URLSearchParams({
      filters:JSON.stringify([{involved:{operator:'=',values:[relationParent[1]]}}])
    }):path;
    if(request)return request(method,target,body);
    const url=new URL(target,base);
    const response=await fetcher(url,{method,redirect:'error',
      headers:{Authorization:'Basic '+Buffer.from('apikey:'+token).toString('base64'),'Content-Type':'application/json'},
      ...(body?{body:JSON.stringify(body)}:{})});
    if(!response.ok)throw Error('Tracker effect returned HTTP '+response.status);
    return response.json();
  };
}
const linkId=(row,name)=>Number(row?._links?.[name]?.href?.match(/\/(\d+)\/?$/)?.[1]);
const wpPath=id=>'/api/v3/work_packages/'+id;
function scopeRow(row,id,payload){
  if(row.id!==id||linkId(row,'project')!==payload.trackerProjectId||
     linkId(row,'parent')!==payload.parentId||linkId(row,'type')!==payload.typeId)
    throw Error('Tracker work package no longer matches approved scope');
}

async function lookupEffect(call,intent){
  const p=intent.payload, patch=intent.target==='tracker_patch';
  const row=await call('GET',wpPath(patch?p.workPackageId:p.from));
  scopeRow(row,patch?p.workPackageId:p.from,p);
  if(patch){
    const matched=row.lockVersion===p.version+1&&
      (p.fields.subject===undefined||row.subject===p.fields.subject)&&
      (p.fields.statusId===undefined||linkId(row,'status')===p.fields.statusId);
    return {receipt:matched?{id:row.id,lockVersion:row.lockVersion}:null,version:row.lockVersion};
  }
  scopeRow(await call('GET',wpPath(p.to)),p.to,p);
  const relations=await call('GET',wpPath(p.from)+'/relations');
  const rows=relations._embedded?.elements;
  if(!Array.isArray(rows)||relations.total!==rows.length||relations._links?.nextByOffset)
    throw Error('Incomplete tracker relation inventory');
  const matches=rows.filter(r=>(r.type==='follows'&&linkId(r,'from')===p.from&&linkId(r,'to')===p.to)||
    (r.type==='precedes'&&linkId(r,'from')===p.to&&linkId(r,'to')===p.from));
  if(matches.length>1)throw Error('Multiple tracker relations match an approved edge');
  return {receipt:matches.length?{id:matches[0].id}:null};
}

async function deliverEffect(pool,projectId,intentId,call){
  const snapshot=(db,lock=false)=>db.query(`SELECT * FROM pm_planning.write_intents WHERE id=$1 AND project_id=$2
    AND target IN ('tracker_patch','tracker_relation') AND publisher='incremental'${lock?' FOR UPDATE':''}`,
  [intentId,projectId]).then(result=>result.rows[0]);
  const seen=await snapshot(pool);
  if(!seen)throw Error('Unknown approved tracker effect');
  if(seen.state==='confirmed')return seen.response_meta;
  const p=seen.payload,patch=seen.target==='tracker_patch';
  if(hash(p)!==seen.payload_hash)throw Error('Tracker effect payload changed');
  if(process.env.AUTO_PM_PLANNING_MULTI_PROJECT==='1'){
    const bound=await require('./planning-setup.cjs').scope(pool,projectId,{incremental:true});
    if(!bound||p.trackerProjectId!==bound.trackerProjectId)throw Error('Tracker effect is outside the bound OpenProject destination');
  }
  const scope=require('./feature-tracker-scope.cjs');
  const binding=await scope.parentBinding(pool,projectId);
  if(binding&&binding.trackerProjectId!==p.trackerProjectId)throw Error('Tracker effect destination changed.');
  for(const workPackageId of [p.workPackageId,p.from,p.to].filter(Number.isSafeInteger)){
    if(binding)await scope.assertOwned(pool,projectId,workPackageId);
    await require('./story-substitutions.cjs').admission(pool,projectId,workPackageId);
  }
  const existing=await lookupEffect(call,seen);
  if(patch&&p.fields.statusId!==undefined){
    const status=await call('GET','/api/v3/statuses/'+p.fields.statusId);
    if(status.id!==p.fields.statusId||status.isClosed!==true)throw Error('Approved status is not closed');
  }
  const claim=await tx(pool,async db=>{
    const mode=await lockProjectMode(db,projectId);
    const intent=await snapshot(db,true);
    if(!intent||intent.payload_hash!==seen.payload_hash)throw Error('Tracker effect changed');
    if(intent.state==='confirmed')return {previous:intent.response_meta};
    if(intent.state==='abandoned')throw Error('Tracker effect was withdrawn');
    if(intent.lease_until&&new Date(intent.lease_until)>new Date())throw Error('Tracker effect already has a live owner');
    if(!existing.receipt){
      assertMode(mode,'incremental',intent.mode_epoch);
      if(intent.state!=='reserved')throw Error('Uncertain tracker effect requires reconciliation');
      if(patch&&existing.version!==p.version)throw Error('Tracker version changed; review the change again');
    }
    if(patch){
      const {rows:[change]}=await db.query("SELECT status FROM pm_planning.change_requests WHERE id=$1 AND project_id=$2",
        [p.changeId,projectId]);
      if(change?.status!=='approved')throw Error('Approved change is missing');
    }
    const token=randomUUID();
    await db.query(`UPDATE pm_planning.write_intents SET state=$2,attempt=attempt+1,owner_token=$3,
      lease_until=${require("./timeout-policy.cjs").sqlExpiry("workspace.planning-effects.lease.1","now()")},send_started_at=coalesce(send_started_at,now()) WHERE id=$1`,
    [intentId,existing.receipt?'uncertain':'sending',token]);
    return {token};
  });
  if(claim.previous)return claim.previous;
  let receipt=existing.receipt;
  if(!receipt){
    if(patch){
      const body={lockVersion:p.version};
      if(p.fields.subject!==undefined)body.subject=p.fields.subject;
      if(p.fields.statusId!==undefined)body._links={status:{href:'/api/v3/statuses/'+p.fields.statusId}};
      await call('PATCH',wpPath(p.workPackageId),body);
    }else await call('POST',wpPath(p.from)+'/relations',{type:'follows',_links:{to:{href:wpPath(p.to)}}});
    receipt=(await lookupEffect(call,seen)).receipt;
  }
  if(!positive(receipt?.id))throw Error('Could not confirm the exact tracker effect');
  return tx(pool,async db=>{
    await lockProjectMode(db,projectId);
    const updated=await db.query(`UPDATE pm_planning.write_intents SET state='confirmed',external_id=$3,response_meta=$4,
      owner_token=NULL,lease_until=NULL,updated_at=now() WHERE id=$1 AND owner_token=$2 AND lease_until>now()`,
    [intentId,claim.token,String(receipt.id),receipt]);
    if(!updated.rowCount)throw Error('Tracker effect claim expired');
    if(patch){
      await db.query(`UPDATE pm_planning.stories SET state=$2,tracker_lock_version=$3,updated_at=now()
        WHERE id=$1 AND project_id=$4`,[seen.story_id,p.state,receipt.lockVersion,projectId]);
      await finishChange(db,seen,p,projectId);
    }else await db.query("UPDATE pm_planning.story_relations SET state='applied',tracker_relation_id=$2 WHERE id=$1",
      [p.relationId,receipt.id]);
    await db.query(`INSERT INTO pm_planning.audit_log(project_id,operation_id,actor_kind,actor_id,action,entity_type,entity_id,after)
      VALUES ($1,$2,'system','tracker','confirm_effect',$3,$4,$5)`,
    [projectId,seen.operation_id,patch?'change_request':'story_relation',patch?p.changeId:p.relationId,receipt]);
    return receipt;
  });
}

async function finishChange(db,intent,p,projectId){
  const {rows:[pending]}=await db.query("SELECT count(*)::int AS count FROM pm_planning.write_intents WHERE operation_id=$1 AND state<>'confirmed'",
    [intent.operation_id]);
  if(pending.count)return;
  const {rows:[final]}=await db.query("UPDATE pm_planning.change_requests SET status='applied' WHERE id=$1 AND status='approved' RETURNING effects",
    [p.changeId]);
  for(const replacement of final.effects.replacements){
    const {rows:[counter]}=await db.query(`UPDATE pm_planning.epics SET next_story_no=next_story_no+1
      WHERE id=$1 AND project_id=$2 RETURNING next_story_no-1 AS number`,[intent.epic_id,projectId]);
    const key=p.parentId+'-S'+String(counter.number).padStart(3,'0');
    await db.query(`INSERT INTO pm_planning.stories(id,project_id,epic_id,number,story_key,state,origin,adopted_snapshot)
      VALUES ($1,$2,$3,$4,$5,'pending','incremental',$6)`,[randomUUID(),projectId,intent.epic_id,counter.number,key,replacement]);
  }
}
module.exports.trackerClient=trackerClient;
module.exports.deliverEffect=deliverEffect;

async function withdrawUnsentChange(pool,scope,{id,effectsHash,actor,epoch}){
  if(!actor)throw Error('A signed-in reviewer is required');
  return tx(pool,async db=>{
    const mode=await lockProjectMode(db,scope.projectId);
    if(mode.mode!=='incremental'||mode.epoch!==String(epoch))throw Error('Change mode or epoch changed');
    const {rows:[change]}=await db.query(`SELECT * FROM pm_planning.change_requests
      WHERE id=$1 AND project_id=$2 AND epic_id=$3 FOR UPDATE`,[id,scope.projectId,scope.epicId]);
    if(!change||hash(change.effects)!==effectsHash)throw Error('Change effects changed');
    const op=await operation(db,scope.projectId,'withdraw_change',id,hash({actor,effectsHash,epoch}),mode.epoch);
    if(op.prior)return op.prior;
    if(change.status!=='approved')throw Error('Only an approved unsent change can be withdrawn');
    const {rows}=await db.query(`SELECT id,state,send_started_at,lease_until FROM pm_planning.write_intents
      WHERE project_id=$1 AND target='tracker_patch' AND payload->>'changeId'=$2 FOR UPDATE`,[scope.projectId,id]);
    if(!rows.length||rows.some(row=>row.state!=='reserved'||row.send_started_at||row.lease_until))
      throw Error('Reconcile transmitted or claimed effects before withdrawing');
    const ids=rows.map(row=>row.id);
    await db.query("UPDATE pm_planning.write_intents SET state='abandoned',updated_at=now() WHERE id=ANY($1::uuid[])",[ids]);
    await db.query(`UPDATE pm_planning.event_outbox SET status='sent',owner_token=NULL,lease_until=NULL,sent_at=now()
      WHERE project_id=$1 AND topic='tracker_effect' AND body->>'intentId'=ANY($2::text[]) AND status IN ('pending','sending')`,
    [scope.projectId,ids]);
    await db.query("UPDATE pm_planning.change_requests SET status='rejected',decided_by=$2,decided_at=now() WHERE id=$1",[id,actor]);
    return record(db,{operationId:op.id,projectId:scope.projectId,actor,action:'withdraw_change',entityId:id,
      result:{id,status:'rejected',abandonedIntents:ids}});
  });
}
module.exports.withdrawUnsentChange=withdrawUnsentChange;
