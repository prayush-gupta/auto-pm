// Isolated Gate 2 prototype. The running Workspace server does not load this module.
const {createHash,randomUUID}=require('node:crypto');

const canonical=value=>JSON.stringify(value,(_,item)=>
  item&&typeof item==='object'&&!Array.isArray(item)
    ? Object.fromEntries(Object.keys(item).sort().map(key=>[key,item[key]]))
    : item);
const hash=value=>createHash('sha256').update(canonical(value)).digest('hex');
const controlKey='grooming:admission:control';
const updateConflict='urn:openproject-org:api:v3:errors:UpdateConflict';

function createGroomingAdmission(pool,{leaseMs}={}){
  const leaseDuration=()=>leaseMs??require('./timeout-policy.cjs').get('grooming.admissionLease');
  async function transaction(action){
    const db=await pool.connect();
    try{
      await db.query('BEGIN');
      const result=await action(db);
      await db.query('COMMIT');
      return result;
    }catch(error){
      await db.query('ROLLBACK');
      throw error;
    }finally{db.release();}
  }
  async function control(db){
    await db.query(`INSERT INTO pm_planning.operations(id,kind,idempotency_key,request_hash,status,max_attempts,result_ref,finished_at)
      VALUES ($1,'groom_admission_control',$2,$3,'succeeded',1,'{"held":false}',now())
      ON CONFLICT(idempotency_key) DO NOTHING`,[randomUUID(),controlKey,hash(controlKey)]);
    const {rows:[row]}=await db.query(
      'SELECT * FROM pm_planning.operations WHERE idempotency_key=$1 FOR UPDATE',[controlKey]);
    return row;
  }
  async function setHold(held){
    if(typeof held!=='boolean')throw Error('Invalid grooming hold');
    return transaction(async db=>{
      await control(db);
      await db.query('UPDATE pm_planning.operations SET result_ref=$2 WHERE idempotency_key=$1',
        [controlKey,{held}]);
    });
  }
  async function admit(event){
    const {event_id: eventId,work_package_id: wp,lock_version: version,project_id: project}=event;
    if(typeof eventId!=='string'||!eventId.trim()||!Number.isSafeInteger(wp)||wp<1
      ||!Number.isSafeInteger(version)||version<0||!Number.isSafeInteger(project)||project<1){
      throw Error('Invalid grooming event identity');
    }
    const key='grooming:event:'+eventId;
    const fingerprint=hash({event_id:eventId,work_package_id:wp,lock_version:version,project_id:project,
      type:event.type,status:event.status});
    return transaction(async db=>{
      const gate=await control(db);
      await db.query(`INSERT INTO pm_planning.operations(id,kind,idempotency_key,request_hash,status,max_attempts,result_ref)
        VALUES ($1,'groom_event',$2,$3,'queued',3,$4) ON CONFLICT(idempotency_key) DO NOTHING`,
      [randomUUID(),key,fingerprint,{event}]);
      const {rows:[op]}=await db.query(`SELECT *,lease_until<=now() AS expired FROM pm_planning.operations
        WHERE idempotency_key=$1 FOR UPDATE`,[key]);
      if(op.request_hash!==fingerprint){
        const error=Error('Grooming event identity conflict');
        error.code='GROOM_EVENT_CONFLICT';
        throw error;
      }
      const disposition=(status,extra)=>({status,event_id:eventId,operation_id:op.id,...extra});
      if(op.status==='succeeded')return disposition('completed');
      if(op.status==='failed'&&op.failure_reason==='tracker_update_conflict'){
        return disposition('failed',{reason:op.failure_reason});
      }
      if(gate.result_ref.held)return disposition('held');
      if(op.status==='running'&&!op.expired)return disposition('pending');
      if(!['queued','running','needs_retry'].includes(op.status))return disposition('blocked');
      const samePackage=await db.query(`SELECT 1 FROM pm_planning.operations WHERE kind='groom_event'
        AND id<>$1 AND status IN ('running','needs_retry')
        AND result_ref->'event'->>'work_package_id'=$2 LIMIT 1`,[op.id,String(wp)]);
      if(samePackage.rowCount)return disposition('pending');
      const uncertain=await db.query(`UPDATE pm_planning.write_intents SET state='uncertain',updated_at=now()
        WHERE operation_id=$1 AND state='sending' RETURNING id`,[op.id]);
      const unresolved=uncertain.rowCount||(await db.query(
        "SELECT 1 FROM pm_planning.write_intents WHERE operation_id=$1 AND state='uncertain' LIMIT 1",[op.id])).rowCount;
      if(unresolved){
        await db.query(`UPDATE pm_planning.operations SET status='needs_retry',owner_token=NULL,lease_until=NULL,
          failure_reason='tracker_effect_uncertain' WHERE id=$1`,[op.id]);
        return disposition('reconcile');
      }
      if(op.retry_count>=op.max_attempts){
        await db.query("UPDATE pm_planning.operations SET status='failed',finished_at=now() WHERE id=$1",[op.id]);
        return disposition('blocked');
      }
      const owner=randomUUID();
      await db.query(`UPDATE pm_planning.operations SET status='running',owner_token=$2,
        retry_count=retry_count+1,lease_until=CASE WHEN $3::double precision IS NULL THEN 'infinity'::timestamptz ELSE now()+($3*interval '1 millisecond') END,
        started_at=COALESCE(started_at,now()),heartbeat_at=now() WHERE id=$1`,[op.id,owner,leaseDuration()]);
      return disposition('claimed',{owner_token:owner});
    });
  }
  async function owned(db,claim){
    const {rows:[op]}=await db.query(`SELECT *,lease_until>now() AS valid FROM pm_planning.operations
      WHERE id=$1 FOR UPDATE`,[claim.operation_id]);
    if(!op?.valid||op.status!=='running'||op.owner_token!==claim.owner_token)throw Error('Grooming claim lost');
    return op;
  }
  async function perform(claim,{step,expectedVersion,payload,send}){
    if(!['start','description','final'].includes(step)||!Number.isSafeInteger(expectedVersion)||expectedVersion<0){
      throw Error('Invalid grooming tracker effect');
    }
    const intent=await transaction(async db=>{
      const op=await owned(db,claim);
      const wp=op.result_ref.event.work_package_id;
      const key=wp+':groom:'+step, fingerprint=hash(payload);
      const predecessor={description:'start',final:'description'}[step];
      if(predecessor){
        const {rows:[previous]}=await db.query(`SELECT response_meta FROM pm_planning.write_intents
          WHERE operation_id=$1 AND resource_key=$2 AND state='confirmed'`,[op.id,wp+':groom:'+predecessor]);
        if(previous?.response_meta?.lockVersion!==expectedVersion)throw Error('Grooming predecessor is not confirmed');
      }else if(op.result_ref.event.lock_version!==expectedVersion){
        throw Error('Grooming start version does not match the original event');
      }
      const {rows:[prior]}=await db.query(`SELECT * FROM pm_planning.write_intents
        WHERE operation_id=$1 AND target='tracker_patch' AND action='update' AND resource_key=$2`,[op.id,key]);
      if(prior?.state==='confirmed'){
        if(prior.payload_hash!==fingerprint)throw Error('Grooming effect payload conflict');
        return prior;
      }
      if(prior)throw Error('Uncertain grooming effect must be reconciled');
      const {rows:[row]}=await db.query(`INSERT INTO pm_planning.write_intents
        (id,operation_id,target,action,resource_key,expected_tracker_version,payload,payload_hash,state,owner_token,lease_until,external_id)
        VALUES ($1,$2,'tracker_patch','update',$3,$4,$5,$6,'sending',$7,$8,$9) RETURNING *`,
      [randomUUID(),op.id,key,expectedVersion,payload,fingerprint,claim.owner_token,op.lease_until,String(wp)]);
      return row;
    });
    if(intent.state==='confirmed')return intent.response_meta;
    // If transport, persistence, or lease ownership fails, retain the durable sending intent.
    // A later claimant quarantines it. A missing response cannot authorize another PATCH.
    const effect={intentId:intent.id,workPackageId:Number(intent.external_id),expectedVersion,payload};
    const receipt=await send(effect);
    const rejection=receipt?.rejection;
    if(rejection?.status===409&&rejection.errorIdentifier===updateConflict
      &&rejection.intentId===effect.intentId&&rejection.workPackageId===effect.workPackageId
      &&rejection.expectedVersion===expectedVersion){
      await transaction(async db=>{
        const op=await owned(db,claim);
        const updated=await db.query(`UPDATE pm_planning.write_intents
          SET state='failed',response_meta=$2,updated_at=now()
          WHERE id=$1 AND owner_token=$3 AND state='sending'`,[intent.id,{rejection},claim.owner_token]);
        if(!updated.rowCount)throw Error('Grooming intent fence lost');
        await db.query(`UPDATE pm_planning.operations SET status='failed',owner_token=NULL,lease_until=NULL,
          failure_reason='tracker_update_conflict',finished_at=now() WHERE id=$1`,[op.id]);
      });
      return {rejection};
    }
    if(receipt?.workPackageId!==Number(intent.external_id)||receipt.lockVersion!==expectedVersion+1){
      throw Error('Tracker write outcome is uncertain');
    }
    await transaction(async db=>{
      await owned(db,claim);
      const updated=await db.query(`UPDATE pm_planning.write_intents SET state='confirmed',response_meta=$2,updated_at=now()
        WHERE id=$1 AND owner_token=$3 AND state='sending'`,[intent.id,receipt,claim.owner_token]);
      if(!updated.rowCount)throw Error('Grooming intent fence lost');
    });
    return receipt;
  }
  async function reconcile(operationId,step,verify){
    return transaction(async db=>{
      const {rows:[op]}=await db.query('SELECT * FROM pm_planning.operations WHERE id=$1 FOR UPDATE',[operationId]);
      if(op?.status!=='needs_retry')throw Error('Grooming operation is not awaiting reconciliation');
      const wp=op.result_ref.event.work_package_id;
      const {rows:[intent]}=await db.query(`SELECT * FROM pm_planning.write_intents
        WHERE operation_id=$1 AND resource_key=$2 AND state='uncertain' FOR UPDATE`,[operationId,wp+':groom:'+step]);
      if(!intent)throw Error('Uncertain grooming intent not found');
      const proof=verify(intent);
      if(!proof||proof.intentId!==intent.id||proof.workPackageId!==wp
         ||proof.lockVersion!==Number(intent.expected_tracker_version)+1
         ||proof.payloadHash!==intent.payload_hash||typeof proof.attribution!=='string'||!proof.attribution.trim()){
        throw Error('Attributable tracker evidence required');
      }
      await db.query("UPDATE pm_planning.write_intents SET state='confirmed',response_meta=$2,updated_at=now() WHERE id=$1",[intent.id,proof]);
      return proof;
    });
  }
  async function complete(claim){
    return transaction(async db=>{
      const op=await owned(db,claim);
      const {rows}=await db.query("SELECT resource_key,state FROM pm_planning.write_intents WHERE operation_id=$1",[op.id]);
      const wp=op.result_ref.event.work_package_id;
      if(rows.length!==3||!['start','description','final'].every(step=>
        rows.some(row=>row.state==='confirmed'&&row.resource_key===wp+':groom:'+step))){
        throw Error('Grooming effects are not all confirmed');
      }
      await db.query(`UPDATE pm_planning.operations SET status='succeeded',owner_token=NULL,lease_until=NULL,
        finished_at=now(),failure_reason=NULL WHERE id=$1`,[op.id]);
      return {status:'completed',event_id:op.result_ref.event.event_id};
    });
  }
  async function outcome(eventId){
    const {rows:[row]}=await pool.query(`SELECT status,failure_reason FROM pm_planning.operations
      WHERE idempotency_key=$1 AND kind='groom_event'`,['grooming:event:'+eventId]);
    if(!row)throw Error('Grooming operation not found');
    if(row.status==='failed'&&row.failure_reason==='tracker_update_conflict'){
      return {event_id:eventId,status:'failed',reason:row.failure_reason};
    }
    return {event_id:eventId,status:'pending'};
  }
  async function renew(claim){
    const {rowCount}=await pool.query(`UPDATE pm_planning.operations
      SET heartbeat_at=now(),lease_until=CASE WHEN $3::double precision IS NULL THEN 'infinity'::timestamptz ELSE now()+($3*interval '1 millisecond') END
      WHERE id=$1 AND owner_token=$2 AND status='running' AND lease_until>now()`,
    [claim.operation_id,claim.owner_token,leaseDuration()]);
    if(!rowCount)throw Error('Grooming claim lost');
  }
  async function pending(){
    const {rows}=await pool.query(`SELECT result_ref->'event' AS event FROM pm_planning.operations
      WHERE kind='groom_event' AND status IN ('queued','running','needs_retry') ORDER BY created_at,id`);
    return rows.map(row=>row.event);
  }
  return {setHold,admit,perform,reconcile,complete,renew,pending,outcome};
}

module.exports={createGroomingAdmission};
