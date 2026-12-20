'use strict';
const {randomUUID}=require('node:crypto');
const {hash}=require('./planning-modes.cjs'),bindings=require('./model-bindings.cjs');
const chat=require('./compatible-chat.cjs');
const capacity=require('./profile-capacity.cjs');
function create({pool,settings,retainResults,streaming,transport=require('./compatible-endpoint.cjs').postChat,secrets=require('./project-api-keys.cjs').masterStore}){
 async function transaction(fn){const db=await pool.connect();try{await db.query('BEGIN');const result=await fn(db);await db.query('COMMIT');return result;}catch(e){await db.query('ROLLBACK');throw e;}finally{db.release();}}
 return async function infer(kind,body,options,binding){
  const {identity,operationId=null,role=kind,beforeDispatch,isTest=false}=options;
  if(!['chat','generate'].includes(kind))throw bindings.failure('CLOSED_UNSUPPORTED','Cloud embeddings are not supported.');
  if(identity&&!retainResults)throw bindings.failure('replay_unavailable','Result replay is disabled.');
  if(body.model!==binding.model)throw bindings.failure('MODEL_BINDING_CHANGED','The requested model differs from the saved agent assignment.');
  const project=identity?.projectId||options.projectId||require('./tracing.cjs').projectId();
  const signal=require('./project-control.cjs').signal(options.signal),id=randomUUID(),callKey=identity?hash([operationId,identity.stepKey,identity.attempt]):id;
  const requestHash=hash({kind,body,binding:bindings.identity(binding)});
  const timeouts=require('./timeout-policy.cjs');
  const deadline=Math.min(timeouts.deadline('model.closed.dispatch'),timeouts.deadline('workspace.closed-model-broker.deadline.1'));
  signal?.throwIfAborted();
  const admission=await transaction(async db=>{
   if(identity){
    if(!(await db.query('SELECT 1 FROM pm_planning.operations WHERE id=$1 AND project_id=$2 AND inference_actor=$3 AND kind=$4',[operationId,project,identity.actor,identity.kind??'workspace_inference'])).rowCount)throw bindings.failure('scope_denied','Operation does not belong to the caller.');
   }
   if(identity?.replayOnly!==true){
    const inserted=await db.query(`INSERT INTO pm_planning.llm_calls
     (id,call_key,lane_id,role,requested_model,provider,status,attempt,request_hash,operation_id,project_id,key_id,key_label,configuration_revision,is_test,dispatch_expires_at)
     SELECT $1,$2,NULL,$3,$4,'openai_compatible','queued',$5,$6,$7,$8,k.id,k.label,$10,$11,$12
     FROM pm_workspace.project_api_keys k WHERE k.managed_tool IS NULL AND (k.project=$8 OR (k.project IS NULL AND (k.parent_project_id IS NULL OR k.parent_project_id=(SELECT parent_project_id FROM pm_workspace.features WHERE id=$8)))) AND k.id=$9 AND k.deleted_at IS NULL
     ON CONFLICT(call_key) DO NOTHING`,[id,callKey,role,body.model,identity?.attempt??1,requestHash,operationId,project,binding.key_id,binding.configuration_revision,isTest,new Date(deadline)]);
    if(inserted.rowCount)return {dispatch:true};
   }
   const prior=(await db.query(`SELECT c.status,c.request_hash,c.provider_error,r.result FROM pm_planning.llm_calls c
    LEFT JOIN pm_planning.llm_results r ON r.call_key=c.result_ref AND r.operation_id=c.operation_id AND r.expires_at>clock_timestamp()
    WHERE c.call_key=$1 AND c.operation_id IS NOT DISTINCT FROM $2`,[callKey,operationId])).rows[0];
   if(!prior)throw bindings.failure('KEY_MISSING','Key missing. This agent cannot run.');
   if(prior.request_hash!==requestHash)throw bindings.failure('request_conflict','Request changed for this call key.');
   if(['queued','running'].includes(prior.status))throw bindings.failure('in_progress','Call is in progress.');
   if(prior.status==='succeeded'&&prior.result)return {result:prior.result};
   if(prior.provider_error)throw chat.error(prior.provider_error);
   throw bindings.failure('reconciliation_required','Call outcome requires reconciliation. No request was resent.');
  });
  if(!admission.dispatch)return admission.result;
  require('./live-desk-model.cjs').bindExecution(id);
  const controller=new AbortController(),upstreamSignal=signal?AbortSignal.any([signal,controller.signal]):controller.signal;
  const timer=setTimeout(()=>controller.abort(bindings.failure('MODEL_TIMEOUT','Model deadline exceeded.')),Math.max(1,deadline-Date.now()));
  timer.unref();
  let sanitize=value=>String(value??''),content='',sent=false,result;
  const check=async()=>{
   upstreamSignal.throwIfAborted();if(Date.now()>=deadline)throw bindings.failure('reconciliation_required','Inference dispatch deadline elapsed.');
   await beforeDispatch?.();
   const current=await bindings.resolve(pool,settings(),project,role,{model:body.model,testAssignment:options.testAssignment});bindings.assertSame(binding,current);upstreamSignal.throwIfAborted();
  };
  const capacityChanged=()=>Object.assign(bindings.failure('MODEL_CAPACITY_CHANGED','Provider capacity changed before dispatch. Review the configured limits and start a new attempt explicitly.'),{status:409});
  const checkpoint=async(state)=>pool.query(`INSERT INTO pm_planning.llm_checkpoints(call_id,generation,sequence,content,estimated_tokens,state,termination_reason)
   VALUES($1,0,1,$2,$3,$4,$5) ON CONFLICT(call_id) DO UPDATE SET sequence=llm_checkpoints.sequence+1,content=excluded.content,estimated_tokens=excluded.estimated_tokens,state=excluded.state,termination_reason=excluded.termination_reason,saved_at=clock_timestamp()`,[id,content,Math.ceil(content.length/4),state,state==='interrupted'?'closed_stream_interrupted':null]);
  try{
   await check();
   const prepare=async()=>capacity.admit(await capacity.resolve(binding,settings(),{signal:upstreamSignal}),body,{role,summarizeContext:options.summarizeContext,selectInput:options.selectInput,ignoreEstimate:options.ignoreEstimate,taskLimits:await options.taskLimits?.()}).body;
   const outbound=await prepare();
   const row=(await pool.query('SELECT project,sealed,label,parent_project_id,legacy_aad_feature_id FROM pm_workspace.project_api_keys WHERE managed_tool IS NULL AND (project=$1 OR (project IS NULL AND (parent_project_id IS NULL OR parent_project_id=(SELECT parent_project_id FROM pm_workspace.features WHERE id=$1)))) AND id=$2 AND deleted_at IS NULL',[project,binding.key_id])).rows[0];
   if(!row)throw bindings.failure('KEY_MISSING','Key missing. This agent cannot run.');
   const key=require('./project-api-keys.cjs').openKey(secrets(),row,binding.key_id);sanitize=chat.sanitizer(key);
   const running=await pool.query("UPDATE pm_planning.llm_calls SET status='running',started_at=clock_timestamp() WHERE id=$1 AND status='queued'",[id]);
   if(!running.rowCount)throw bindings.failure('reconciliation_required','Call was already settled.');
   require('./live-desk-model.cjs').begin();
   // No transport retry. The shared helper rechecks authority after TLS.
   const response=await transport(binding.base_url,{key,body:chat.request(kind,outbound,streaming&&!isTest),signal:upstreamSignal,check:async()=>{await check();
    const latest=(await pool.query('SELECT sealed FROM pm_workspace.project_api_keys WHERE managed_tool IS NULL AND (project=$1 OR (project IS NULL AND (parent_project_id IS NULL OR parent_project_id=(SELECT parent_project_id FROM pm_workspace.features WHERE id=$1)))) AND id=$2 AND deleted_at IS NULL',[project,binding.key_id])).rows[0];
    if(!latest||latest.sealed!==row.sealed)throw bindings.failure('KEY_CHANGED_BEFORE_DISPATCH','Credential changed before dispatch. Run this operation again explicitly.');
    const current=await prepare();
    if(hash(current)!==hash(outbound))throw capacityChanged();
    sent=true;
   }});
   let lastCheckpoint=Date.now();
   result=await chat.read(response,{kind,sanitize,onContent:async text=>{upstreamSignal.throwIfAborted();content=text;await require('./live-desk-model.cjs').observe(content,{model:body.model,reasoning_separate:true});if(Date.now()-lastCheckpoint>2000){await checkpoint('output');lastCheckpoint=Date.now();}}});
   if(result.done_reason==='length')throw chat.error('Provider output limit reached. Partial output is incomplete.');
   await check();await checkpoint('completed');
   await transaction(async db=>{
    await db.query(`UPDATE pm_planning.llm_calls SET status='succeeded',finished_at=clock_timestamp(),actual_model=$2,prompt_tokens=$3,completion_tokens=$4,result_ref=CASE WHEN $5 THEN call_key ELSE NULL END WHERE id=$1`,[id,result.model,result.prompt_eval_count,result.eval_count,Boolean(identity)]);
    if(identity){
     await db.query(`INSERT INTO pm_planning.llm_results(call_key,operation_id,result,created_at,expires_at) SELECT call_key,operation_id,$2,finished_at,${require('./timeout-policy.cjs').sqlExpiry('model.resultRetention')} FROM pm_planning.llm_calls WHERE id=$1`,[id,result]);
     await db.query("UPDATE pm_planning.operations SET status='succeeded',finished_at=clock_timestamp() WHERE id=$1",[operationId]);
    }
   });
   return result;
  }catch(error){
   const safe=Object.assign(Error(sanitize(error.message).slice(0,16000)),{code:error.code||'CLOSED_PROVIDER_ERROR',providerError:error.status?false:true,status:error.status,noRetry:true,upstreamStatus:error.upstreamStatus});
   await checkpoint('interrupted').catch(()=>{});
   await pool.query(`UPDATE pm_planning.llm_calls SET status=$2,finished_at=clock_timestamp(),error_code=$3,provider_error=$4,actual_model=$5,prompt_tokens=$6,completion_tokens=$7 WHERE id=$1`,[id,sent&&!error.providerError?'uncertain':'failed',safe.code,safe.message,result?.model??null,result?.prompt_eval_count??null,result?.eval_count??null]);
   if(operationId)await pool.query("UPDATE pm_planning.operations SET status='failed',finished_at=clock_timestamp(),failure_reason=$2 WHERE id=$1",[operationId,safe.message]);
   throw safe;
  }finally{clearTimeout(timer);controller.abort();}
 };
}
module.exports={create};
