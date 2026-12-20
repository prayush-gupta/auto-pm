const {createHash,randomUUID}=require('node:crypto');

function canonical(value){
  if(Array.isArray(value))return value.map(canonical);
  if(value&&typeof value==='object')
    return Object.fromEntries(Object.keys(value).sort().map(key=>[key,canonical(value[key])]));
  return value;
}
const hash=value=>createHash('sha256').update(JSON.stringify(canonical(value))).digest('hex');

async function transaction(db,fn){
  await db.query('BEGIN');
  try{
    const result=await fn();
    await db.query('COMMIT');
    return result;
  }catch(error){
    await db.query('ROLLBACK');
    throw error;
  }
}

async function projectTransaction(pool,fn){
  const db=await pool.connect();
  try{return await transaction(db,()=>fn(db));}finally{db.release();}
}

async function lockProjectMode(db,id){
  const {rowCount}=await db.query('SELECT id FROM pm_workspace.features WHERE id=$1 FOR UPDATE',[id]);
  if(!rowCount)throw Error('Unknown project');
  await db.query('INSERT INTO pm_planning.project_modes(project_id) VALUES ($1) ON CONFLICT DO NOTHING',[id]);
  const {rows:[row]}=await db.query('SELECT * FROM pm_planning.project_modes WHERE project_id=$1',[id]);
  return row;
}

function assertMode(row,mode,epoch){
  if(row.mode!==mode)throw Error('Wrong publication mode');
  if(String(epoch)!==row.epoch)throw Error('Stale publication epoch');
  if(row.draining)throw Error('Project publications are draining');
}

async function modesInstalled(db){
  const {rows:[row]}=await db.query("SELECT to_regclass('pm_planning.project_modes') IS NOT NULL AS installed");
  return row?.installed===true;
}

async function managedLegacy(db,project){
  const result=await db.query('SELECT 1 FROM pm_planning.project_modes WHERE project_id=$1 AND tracker_project_id IS NOT NULL',[project.id]);
  return result.rowCount===1;
}

async function legacyEpoch(db,project){
  const scope=null;
  if((scope&&scope!==project.id)||!await modesInstalled(db)||!await managedLegacy(db,project))return null;
  return transaction(db,async()=>{
    const mode=await lockProjectMode(db,project.id);
    const epoch=project.publicationEpoch??mode.epoch;
    assertMode(mode,'legacy_backlog',epoch);
    project.publicationEpoch=epoch;
    return epoch;
  });
}

async function legacyWrite(db,project,kind,key,payload,send){
  const scope=null;
  if((scope&&scope!==project.id)||!await managedLegacy(db,project)){
    if(project.parent_project_id)throw Error('Feature destination is unavailable. Reload before publishing.');
    return send();
  }
  if(project.publicationEpoch==null&& !await modesInstalled(db))return send();
  const epoch=project.publicationEpoch;
  const resource=project.id+':legacy:'+key;
  const digest=hash(payload);
  const claim=await transaction(db,async()=>{
    const mode=await lockProjectMode(db,project.id);
    assertMode(mode,'legacy_backlog',epoch);
    if(project.parent_project_id&&Number(mode.tracker_project_id)!==payload.project_id)
      throw Error('Feature destination changed before publication. Reload the approved plan.');
    const {rows:[old]}=await db.query(`SELECT * FROM pm_planning.write_intents
      WHERE resource_key=$1 FOR UPDATE`,[resource]);
    if(old){
      if(old.mode_epoch!==epoch||old.payload_hash!==digest||old.target!==kind||hash(old.payload)!==digest)
        throw Error('Legacy write no longer matches its reserved payload or epoch');
      if(old.state==='confirmed')return {receipt:old.response_meta};
      throw Error('Unconfirmed legacy write requires tracker reconciliation');
    }
    const operation=randomUUID(),id=randomUUID(),token=randomUUID();
    await db.query(`INSERT INTO pm_planning.operations
      (id,project_id,kind,idempotency_key,request_hash,status,max_attempts,mode_epoch,owner_token,lease_until,started_at)
      VALUES ($1,$2,'legacy_publish',$3,$4,'running',1,$5,$6,${require("./timeout-policy.cjs").sqlExpiry("workspace.planning-modes.lease.1","now()")},now())`,
    [operation,project.id,resource,digest,epoch,token]);
    await db.query(`INSERT INTO pm_planning.write_intents
      (id,operation_id,project_id,target,action,resource_key,marker,payload,payload_hash,state,
       publisher,mode_epoch,attempt,owner_token,lease_until,send_started_at)
      VALUES ($1,$2,$3,$4,'create',$5,$6,$7,$8,'sending','legacy_backlog',$9,1,$10,${require("./timeout-policy.cjs").sqlExpiry("workspace.planning-modes.lease.2","now()")},now())`,
    [id,operation,project.id,kind,resource,payload.identifier||payload.subject,payload,digest,epoch,token]);
    return {id,operation,token};
  });
  if(claim.receipt)return claim.receipt;
  const receipt=await send();
  if(!Number.isSafeInteger(receipt?.id)||receipt.id<1||
    (payload.identifier&&receipt.identifier!==payload.identifier))
    throw Error('Tracker did not confirm the legacy write');
  const saved={id:receipt.id,...(receipt.identifier?{identifier:receipt.identifier}:{}),
    lockVersion:receipt.lockVersion??receipt.lock_version??null};
  await transaction(db,async()=>{
    await lockProjectMode(db,project.id);
    const changed=await db.query(`UPDATE pm_planning.write_intents SET state='confirmed',response_meta=$3,
      external_id=$4,owner_token=NULL,lease_until=NULL,updated_at=now()
      WHERE id=$1 AND owner_token=$2 AND state='sending'`,[claim.id,claim.token,saved,String(saved.id)]);
    if(changed.rowCount!==1)throw Error('Legacy publication fence changed');
    await db.query(`UPDATE pm_planning.operations SET status='succeeded',result_ref=$2,finished_at=now(),
      owner_token=NULL,lease_until=NULL WHERE id=$1`,[claim.operation,saved]);
  });
  return saved;
}
module.exports={modesInstalled,hash,transaction,lockProjectMode,assertMode,legacyEpoch,legacyWrite};

async function reconcileLegacy(pool,projectId,intentId,read){
  const lookup=(db,lock=false)=>db.query(`SELECT * FROM pm_planning.write_intents
    WHERE id=$1 AND project_id=$2 AND publisher='legacy_backlog'${lock?' FOR UPDATE':''}`,[intentId,projectId]).then(r=>r.rows[0]);
  const intent=await lookup(pool);
  if(!intent)throw Error('Unknown legacy publication intent');
  if(intent.state==='confirmed')return intent.response_meta;
  if(!['sending','uncertain'].includes(intent.state)||new Date(intent.lease_until)>new Date()||
    hash(intent.payload)!==intent.payload_hash)throw Error('Legacy publication is still owned or its payload changed');
  const binding=await require('./feature-tracker-scope.cjs').parentBinding(pool,projectId);
  if(binding&&intent.payload.project_id!==binding.trackerProjectId)
    throw Error('Legacy publication must be reconciled against its original Feature destination.');
  const receipt=await read(intent.target,intent.payload);
  if(!Number.isSafeInteger(receipt?.id)||receipt.id<1)throw Error('No attributable legacy tracker receipt');
  const saved={id:receipt.id,...(receipt.identifier?{identifier:receipt.identifier}:{}),lockVersion:receipt.lockVersion??null};
  const db=await pool.connect();
  try{return await transaction(db,async()=>{
    const mode=await lockProjectMode(db,projectId);
    if(binding&&(Number(mode.tracker_project_id)!==binding.trackerProjectId||mode.epoch!==intent.mode_epoch))
      throw Error('Legacy publication destination changed while reconciling.');
    const fresh=await lookup(db,true);
    if(fresh.state==='confirmed')return fresh.response_meta;
    if(fresh.payload_hash!==intent.payload_hash||fresh.owner_token!==intent.owner_token)
      throw Error('Legacy reconciliation fence changed');
    await db.query(`UPDATE pm_planning.write_intents SET state='confirmed',external_id=$2,response_meta=$3,owner_token=NULL,
      lease_until=NULL,updated_at=now() WHERE id=$1`,[intentId,String(saved.id),saved]);
    await db.query(`UPDATE pm_planning.operations SET status='succeeded',finished_at=now(),result_ref=$2,owner_token=NULL,lease_until=NULL
      WHERE id=$1`,[fresh.operation_id,saved]);
    await db.query(`INSERT INTO pm_planning.audit_log(project_id,operation_id,actor_kind,actor_id,action,entity_type,entity_id,after)
      VALUES ($1,$2,'system','tracker','reconcile_legacy_intent','write_intent',$3,$4)`,
    [projectId,fresh.operation_id,intentId,saved]);
    return saved;
  });}finally{db.release();}
}
module.exports.reconcileLegacy=reconcileLegacy;

module.exports.projectTransaction=projectTransaction;
