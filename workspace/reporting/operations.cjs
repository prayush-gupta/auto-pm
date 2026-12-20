'use strict';
const crypto=require('node:crypto'),{transaction}=require('../iam/transaction.cjs');
const canonical=value=>value&&typeof value.toJSON==='function'?canonical(value.toJSON()):Array.isArray(value)?value.map(canonical):value&&typeof value==='object'?Object.fromEntries(Object.keys(value).sort().map(key=>[key,canonical(value[key])])):value;
const hash=value=>crypto.createHash('sha256').update(JSON.stringify(canonical(value))).digest('hex');
const conflict=message=>Object.assign(Error(message),{status:409,code:'REPORTING_OPERATION_CONFLICT'});
async function bounded(fn,signal){
 signal.throwIfAborted();let abort;
 try{return await Promise.race([fn(),new Promise((_,reject)=>{abort=()=>reject(signal.reason);signal.addEventListener('abort',abort,{once:true});})]);}
 finally{signal.removeEventListener('abort',abort);}
}
async function run(pool,spec,reserve,perform,finalize){
 require('../project-control.cjs').check();
 const timeoutMs=spec.timeoutMs??540000;
 if(!Number.isSafeInteger(timeoutMs)||timeoutMs<=0||timeoutMs>540000)throw Error('Invalid reporting operation wall limit');
 const requestHash=hash(spec.request),owner=crypto.randomUUID(),key=spec.key||crypto.randomUUID();
 const operation=await transaction(pool,async db=>{
  await require('../timeout-policy.cjs').database(db,'reporting');
  await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',['report-operation:'+spec.project]);
  const gate=(await db.query('SELECT pm_reporting.active_operation($1) AS id',[spec.project])).rows[0];
  const previous=(await db.query('SELECT * FROM pm_reporting.operations WHERE project_id=$1 AND kind=$2 AND (request_key=$3 OR id::text=$3) FOR UPDATE',[spec.project,spec.kind,key])).rows[0];
  if(previous){
   if(previous.request_hash!==requestHash)throw conflict('Operation key was reused with different inputs');
   if(previous.actor!==spec.actor&&(!spec.reconcile||previous.kind==='render'||previous.state==='completed'))throw conflict('Explicit project-member reconciliation is required for another actor’s operation');
   if(previous.state==='completed')return {...previous,replay:true};
   if(['superseded','expired'].includes(previous.state))throw Object.assign(conflict('Operation inputs changed or expired; submit a new operation'),{code:'REPORTING_OPERATION_EXPIRED'});
   if(previous.state==='running'&&new Date(previous.lease_until)>new Date())throw conflict('This reporting operation is already running');
   // Reuse the durable intent and native idempotency key after a lost reply.
   return (await db.query(`UPDATE pm_reporting.operations SET owner=$2,actor=$3,state='running',lease_until=${require("./../timeout-policy.cjs").sqlExpiry("workspace.reporting.operations.lease.1","now()")},error=NULL WHERE id=$1 RETURNING *`,[previous.id,owner,spec.actor])).rows[0];
  }
  if(gate.id)throw Object.assign(conflict('Another reporting operation owns this project; retry its operation ID before starting another'),{operationId:gate.id});
  const expected=await reserve(db);
  return (await db.query(`INSERT INTO pm_reporting.operations(id,project_id,report_id,kind,actor,initiator,request_key,request_hash,request,owner,expected,state,lease_until)
   VALUES($1,$2,$3,$4,$5,$5,$6,$7,$8,$9,$10,'running',${require("./../timeout-policy.cjs").sqlExpiry("workspace.reporting.operations.lease.2","now()")}) RETURNING *`,
   [crypto.randomUUID(),spec.project,spec.report||null,spec.kind,spec.actor,key,requestHash,spec.request,owner,expected])).rows[0];
 });
 if(operation.replay)return operation.result;
 const lease=await require('../renewable-lease.cjs').acquire({key:'workspace.reporting.operations.lease.1',renew:async()=>{
  const result=await pool.query(`UPDATE pm_reporting.operations SET lease_until=${require('../timeout-policy.cjs').sqlExpiry('workspace.reporting.operations.lease.1')} WHERE id=$1 AND project_id=$2 AND owner=$3 AND state='running' AND lease_until>clock_timestamp() RETURNING id`,[operation.id,spec.project,owner]);
  return result.rowCount===1;
 }});
 const controller=new AbortController(),parent=require('../project-control.cjs').signal();
 operation.signal=AbortSignal.any([lease.signal,...(parent?[parent]:[]),controller.signal]);
 const timer=require("./../timeout-policy.cjs").timer("workspace.reporting.operations.deadline.1",()=>controller.abort(Object.assign(Error('Reporting operation wall deadline exceeded'),{code:'REPORTING_OPERATION_TIMEOUT'})),timeoutMs);timer.unref();
 let output,performed=false;
 try{
  require('../project-control.cjs').check();
  output=operation.external_result||await lease.run(()=>require('../project-control.cjs').withSignal(operation.signal,()=>bounded(()=>perform(operation),operation.signal)));performed=true;
  lease.check();
  const retained=await pool.query("UPDATE pm_reporting.operations SET external_result=$3,result_bytes=$4 WHERE id=$1 AND owner=$2 AND state='running' AND lease_until>clock_timestamp() RETURNING id",[operation.id,owner,output,output?.bytes||0]);
  if(retained.rowCount!==1)throw conflict('Operation lease expired; stale output was discarded');
  if(spec.validate)await bounded(()=>spec.validate(operation,output),operation.signal);
  await lease.stop();lease.check();
  return await transaction(pool,async db=>{
   await require('../timeout-policy.cjs').database(db,'reporting');
   require('../project-control.cjs').check();
   operation.signal.throwIfAborted();
   const row=(await db.query("SELECT * FROM pm_reporting.operations WHERE id=$1 AND owner=$2 AND state='running' AND lease_until>clock_timestamp() FOR UPDATE",[operation.id,owner])).rows[0];
   if(!row)throw conflict('Operation lease expired; stale output was discarded');
   const result=await finalize(db,operation,output);
   await db.query("UPDATE pm_reporting.operations SET state='completed',result=$3,finished_at=now(),request='{}',expected='{}',external_request=NULL,external_result=NULL WHERE id=$1 AND owner=$2",[operation.id,owner,result]);
   return result;
  });
 }catch(error){
  // An external write may have succeeded. Keep its project gate until the same
  // operation is reconciled through the engine's durable native receipt.
  await pool.query("UPDATE pm_reporting.operations SET state=CASE WHEN $4 THEN 'superseded' WHEN external_request IS NULL OR kind='render' THEN 'failed' ELSE 'reconcile' END,external_result=CASE WHEN kind='render' OR external_request IS NULL OR $4 THEN NULL ELSE external_result END,result_bytes=CASE WHEN kind='render' THEN 0 ELSE result_bytes END,error=$3,finished_at=now() WHERE id=$1 AND owner=$2 AND state='running'",[operation.id,owner,String(error.message).slice(0,300),(performed||error.nativeRejected)&&error.status===409]);
  error.operationId=operation.id;throw error;
 }finally{clearTimeout(timer);await lease.stop();}
}
async function dispatch(pool,operation,action,payload,engineCall){
 operation.signal?.throwIfAborted();
 const capability=await engineCall(operation.project_id,'capabilities',{},operation.signal);
 if(capability.operationReceipts!==1||capability.dataVersions!==1||capability.designVersions!==1)throw Object.assign(Error('Rebuild the reporting engine with durable operation receipts and version checks before dispatch'),{status:503});
 const body=operation.external_request||{action,payload};
 operation.signal?.throwIfAborted();
 if(!operation.external_request){
  const saved=await pool.query("UPDATE pm_reporting.operations SET external_request=$3 WHERE id=$1 AND owner=$2 AND state='running' AND lease_until>now() RETURNING id",[operation.id,operation.owner,body]);
  if(!saved.rowCount)throw conflict('Operation lease expired before dispatch');
  operation.external_request=body;
 }
 operation.signal?.throwIfAborted();
 return {payload:body.payload,result:await engineCall(operation.project_id,body.action,{...body.payload,operationId:operation.id},operation.signal)};
}
async function completed(pool,project,actor,id){
 const row=(await pool.query("SELECT result FROM pm_reporting.operations WHERE id=$1 AND project_id=$2 AND actor=$3 AND state='completed' AND kind='render' AND finished_at>now()-interval '30 minutes'",[id,project,actor])).rows[0];
 if(!row)throw Object.assign(Error('Preview expired; prepare it again'),{status:404});
 return row.result;
}
async function remember(pool,operation,expected){
 operation.signal?.throwIfAborted();
 const result=await pool.query("UPDATE pm_reporting.operations SET expected=$3 WHERE id=$1 AND owner=$2 AND state='running' AND lease_until>now() RETURNING id",[operation.id,operation.owner,expected]);
 if(!result.rowCount)throw conflict('Operation lease expired before external work');
 operation.expected=expected;
}
async function intent(pool,project,id){
 const row=(await pool.query('SELECT id,report_id,kind,actor,request,request_key,state FROM pm_reporting.operations WHERE project_id=$1 AND id=$2',[project,id])).rows[0];
 if(!row)throw Object.assign(Error('Operation unavailable'),{status:404});
 return row;
}
module.exports={run,dispatch,completed,remember,intent,hash,conflict};
