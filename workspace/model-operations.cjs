const {randomUUID}=require('node:crypto');
const {hash}=require('./planning-modes.cjs');
const {requireInstalledModel}=require('./agent-models.cjs');
const tracing=require('./tracing.cjs');

const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const reply=(status,body)=>({status,body});

async function groomingCallOutcome(db,project,trigger){
  const key='n8n:'+hash([project,'n8n',trigger]);
  const {rows:[row]}=await db.query(`SELECT o.id AS operation_id,c.status,c.error_code,c.call_key,c.attempt,
    r.call_key IS NOT NULL AS retained FROM pm_planning.operations o
    LEFT JOIN pm_planning.llm_calls c ON c.operation_id=o.id
    LEFT JOIN pm_planning.llm_results r ON r.call_key=c.result_ref AND r.operation_id=o.id
    WHERE o.project_id=$1 AND o.idempotency_key=$2 AND o.inference_actor='n8n'
    ORDER BY c.attempt DESC NULLS LAST LIMIT 1`,[project,key]);
  if(!row?.status)return {outcome:'not_started',operation_id:row?.operation_id};
  return {operation_id:row.operation_id,call_key:row.call_key,attempt:row.attempt,outcome:row.status==='succeeded'?'succeeded':
    row.status==='failed'&&row.retained?'failed_with_result':
    ['queued','running'].includes(row.status)?'in_progress':
    row.error_code==='not_dispatched'?'release_failed':'reconciliation_required'};
}

async function retainedGroomingResume(db,project,trigger,operationId,callKey){
  if(typeof operationId!=='string'||!uuid.test(operationId)||typeof callKey!=='string'||
     callKey!==hash([operationId,'groom',2]))return null;
  const {rows:[row]}=await db.query(`SELECT r.result FROM pm_planning.operations o
    JOIN pm_planning.llm_calls c ON c.operation_id=o.id
    JOIN pm_planning.llm_results r ON r.operation_id=o.id AND r.call_key=c.result_ref
    WHERE o.id=$1 AND o.project_id=$2 AND o.idempotency_key=$3 AND o.kind='grooming_inference'
      AND o.inference_actor='n8n' AND o.resumed_at IS NOT NULL
      AND c.call_key=$4 AND c.attempt=2 AND c.status='succeeded' AND r.expires_at>clock_timestamp()`,
  [operationId,project,'n8n:'+hash([project,'n8n',trigger]),callKey]);
  return row?.result??null;
}

async function resumeGrooming(pool,broker,settings,project,actor,input){
  if(!actor?.login)return reply(401,{error:'Sign in to resume grooming.'});
  if(actor.role!=='admin')return reply(403,{error:'Administrator access required.'});
  const {operationId,eventId,originalCallKey,reason,request}=input;
  if(typeof operationId!=='string'||!uuid.test(operationId)||typeof eventId!=='string'||!/^\d+:\d+$/.test(eventId)||
     typeof originalCallKey!=='string'||!/^[a-f0-9]{64}$/.test(originalCallKey)||
     typeof reason!=='string'||!reason.trim()||reason.length>1000||
     !request||typeof request!=='object'||Array.isArray(request)||typeof request.model!=='string')
    return reply(400,{error:'Original operation, trigger, call, request and operator reason are required.'});
  const db=await pool.connect();
  let authorization;
  try{
    await db.query('BEGIN');
    const {rows:[call]}=await db.query(`SELECT c.id,c.request_hash,c.status,c.attempt,c.finished_at,
      o.idempotency_key,o.resumed_at
      FROM pm_planning.operations o JOIN pm_planning.llm_calls c ON c.operation_id=o.id
      WHERE o.id=$1 AND o.project_id=$2 AND o.kind='grooming_inference' AND o.inference_actor='n8n'
        AND c.call_key=$3 AND c.role='groom' AND c.lane_id='local' FOR UPDATE OF o`,
    [operationId,project,originalCallKey]);
    const {rows:[lane]}=await db.query("SELECT state,generation,recovery_evidence FROM pm_planning.model_lanes WHERE lane_id='local' FOR NO KEY UPDATE");
    const evidence=lane?.recovery_evidence;
    const verified=call&&lane.state==='idle'&&evidence?.type==='verified_process_tree_exit'&&
      evidence.call_id===call.id&&String(evidence.reopened_generation)===String(lane.generation)&&
      Array.isArray(evidence.oldPids)&&evidence.oldPids.length>0&&
      evidence.oldPids.every(pid=>Number.isSafeInteger(pid)&&pid>0)&&
      Number.isSafeInteger(evidence.newPid)&&evidence.newPid>0&&!evidence.oldPids.includes(evidence.newPid)&&
      typeof evidence.actor==='string'&&Boolean(evidence.actor.trim())&&
      Number.isFinite(Date.parse(evidence.oldExitVerifiedAt))&&Date.parse(evidence.oldExitVerifiedAt)>=new Date(call.finished_at).getTime();
    if(!verified||call.status!=='uncertain'||call.attempt!==1||call.resumed_at||
       call.request_hash!==hash({kind:'generate',body:request})||
       !/^00-(?!0{32})[a-f0-9]{32}-(?!0{16})[a-f0-9]{16}-[a-f0-9]{2}$/.test(evidence.traceparent||'')||
       typeof evidence.tracker_project_id!=='number'||
       call.idempotency_key!=='n8n:'+hash([project,'n8n',[evidence.tracker_project_id,Number(eventId.split(':')[0]),eventId]])){
      await db.query('ROLLBACK');
      return reply(409,{disposition:'reconciliation_required',error:'Original uncertain call and verified recovery fence are required.'});
    }
    try{await requireInstalledModel(request.model,settings());}
    catch{
      await db.query('ROLLBACK');
      return reply(503,{disposition:'reconciliation_required',error:'Local Ollama is unavailable.'});
    }
    await db.query(`UPDATE pm_planning.operations SET resumed_by=$2,resume_reason=$3,resumed_at=clock_timestamp()
      WHERE id=$1`,[operationId,actor.login,reason.trim()]);
    await db.query('COMMIT');
    authorization={generation:lane.generation,traceparent:evidence.traceparent};
  }catch(error){await db.query('ROLLBACK');throw error;}
  finally{db.release();}
  try{
    const result=await tracing.withParent(authorization.traceparent,()=>broker('generate',require('./grooming-sanitize.cjs').request(request),{
      role:'groom',operationId,requiredGeneration:authorization.generation,
      identity:{projectId:project,actor:'n8n',kind:'grooming_inference',stepKey:'groom',attempt:2},
    }));
    return reply(200,{operationId,eventId,callKey:hash([operationId,'groom',2]),disposition:'result_retained',result});
  }catch(error){return serviceFailure(error,'Authorized local generation did not complete.');}
}

async function serviceOperation(db,{projectId,actor,trigger,executionId,operationId}){
  const operationKind=actor==='runner'?'runner_inference':'grooming_inference';
  const triggerHash=hash([projectId,actor,trigger]);
  const key=actor+':'+triggerHash;
  if(operationId!==undefined){
    if(typeof operationId!=='string'||!uuid.test(operationId))
      throw Object.assign(Error('Invalid operation ID'),{code:'scope_denied'});
    const {rows:[operation]}=await db.query(`UPDATE pm_planning.operations
      SET n8n_execution_id=coalesce(n8n_execution_id,$5)
      WHERE id=$1 AND project_id=$2 AND inference_actor=$3 AND idempotency_key=$4 RETURNING id`,
    [operationId,projectId,actor,key,executionId??null]);
    if(!operation)throw Object.assign(Error('Operation does not belong to this trigger'),{code:'scope_denied'});
    return {id:operation.id,kind:operationKind};
  }
  const {rows:[operation]}=await db.query(`INSERT INTO pm_planning.operations
    (id,project_id,kind,idempotency_key,request_hash,status,max_attempts,inference_actor,n8n_execution_id)
    VALUES($1,$2,$3,$4,$5,'queued',1,$6,$7)
    ON CONFLICT(idempotency_key) DO UPDATE SET idempotency_key=excluded.idempotency_key RETURNING id`,
  [randomUUID(),projectId,operationKind,key,triggerHash,actor,executionId??null]);
  return {id:operation.id,kind:operationKind};
}
async function serviceInference(db,broker,settings,{projectId,actor,trigger,executionId,kind,role,body,dispatchBy,operationId,beforeDispatch}){
  if(['groom','regroom','story-regrooming'].includes(role))body=require('./grooming-sanitize.cjs').request(body);
  const operation=await serviceOperation(db,{projectId,actor,trigger,executionId,operationId});
  return require('./project-control.cjs').run(projectId,()=>tracing.timed('Authenticated '+actor+' inference',{
    'autopm.operation_id':operation.id,
    'n8n.execution_id':executionId,
    'autopm.job_id':actor==='runner'?trigger[0]:undefined,
  },()=>broker(kind,body,{role,operationId:operation.id,dispatchBy,
      identity:{projectId,actor,kind:operation.kind,stepKey:role,attempt:1},
      ...(actor==='runner'?{
        workPackage:trigger[2],
        selectInput:require('./profile-capacity.cjs').runnerSource,
        taskLimits:async()=>{
          const project=(await db.query('SELECT content FROM pm_workspace.features WHERE id=$1',[projectId])).rows[0];
          if(!project)throw Object.assign(Error('Project inference authority is unavailable.'),{code:'scope_denied'});
          const {contextTokens,outputTokens}=require('./public/execution-settings.js').expand(settings().executionSettings,project.content?.settings?.executionSettings);
          return {contextTokens,outputTokens};
        },
      }:{}),
      beforeDispatch:async()=>{await beforeDispatch?.();const b=await require('./model-bindings.cjs').resolve(db,settings(),projectId,role,{model:body.model,frozen:body._modelBinding});if(b.provider==='ollama')await requireInstalledModel(body.model,settings());},
    })));
}

function serviceFailure(error,message){
  if(error.providerError||error.noRetry)return reply(error.status??(error.providerError?502:409),{error:error.message,code:error.code,noRetry:true,provider_status:error.upstreamStatus});
  const statuses={scope_denied:403,in_progress:409,request_conflict:409,reconciliation_required:409};
  return Object.hasOwn(statuses,error.code)?reply(statuses[error.code],{error:message,disposition:error.code}):
    reply(503,{error:message});
}

async function inferenceOperation(db,broker,settings,projectId,actor,input){
  if(!actor)return reply(401,{error:'Sign in to use inference operations.'});
  if(!uuid.test(projectId))return reply(400,{error:'Invalid project ID.'});
  const {action,triggerId,operationId,reason,prompt,callKey}=input;
  if(action==='resume'){
    if(!uuid.test(operationId)||triggerId!==undefined||typeof reason!=='string'||!reason.trim()||reason.length>1000)
      return reply(400,{error:'Resume requires an existing operation and a reason.'});
    const resumed=await db.query(`UPDATE pm_planning.operations SET resumed_by=$3,resume_reason=$4,resumed_at=clock_timestamp()
      WHERE id=$1 AND project_id=$2 AND inference_actor=$3 AND kind='workspace_inference'`,
    [operationId,projectId,actor,reason.trim()]);
    return resumed.rowCount?reply(200,{operationId,disposition:'resume_recorded'}):reply(403,{error:'Operation scope denied.'});
  }
  if(typeof prompt!=='string'||!prompt.trim()||prompt.length>12000)return reply(400,{error:'A bounded prompt is required.'});
  let id=operationId;
  if(action==='start'){
    if(!uuid.test(triggerId)||operationId!==undefined||callKey!==undefined)
      return reply(400,{error:'Start requires a trigger ID and cannot select an existing operation.'});
    const triggerHash=hash([projectId,actor,triggerId]);
    const {rows:[operation]}=await db.query(`INSERT INTO pm_planning.operations
      (id,project_id,kind,idempotency_key,request_hash,status,max_attempts,inference_actor)
      VALUES($1,$2,'workspace_inference',$3,$4,'queued',1,$5)
      ON CONFLICT(idempotency_key) DO UPDATE SET idempotency_key=excluded.idempotency_key RETURNING id`,
    [randomUUID(),projectId,'workspace-inference:'+triggerHash,triggerHash,actor]);
    id=operation.id;
  }else if(action!=='replay'||!uuid.test(operationId)||triggerId!==undefined){
    return reply(400,{error:'Use start with a trigger ID, or replay with an operation ID.'});
  }
  const stepKey='chat',attempt=1;
  const expectedKey=hash([id,stepKey,attempt]);
  if(action==='replay'&&callKey!==expectedKey)return reply(403,{error:'Call key does not belong to this operation.'});
  const model=settings().chatModel;
  try{
    const result=await broker('chat',{model,format:'json',think:false,
      options:{num_ctx:2048,num_predict:256},messages:[{role:'user',content:prompt}]},{
      role:'workspace_inference',operationId:id,
      identity:{projectId,actor,stepKey,attempt,replayOnly:action==='replay'},
      beforeDispatch:()=>requireInstalledModel(model,settings()),
    });
    return reply(200,{operationId:id,callKey:expectedKey,result});
  }catch(error){
    const statuses={scope_denied:403,in_progress:202,request_conflict:409,reconciliation_required:409};
    if(!Object.hasOwn(statuses,error.code))throw error;
    if(error.code==='scope_denied')return reply(403,{error:'Operation scope denied.'});
    return reply(statuses[error.code],{operationId:id,callKey:expectedKey,disposition:error.code});
  }
}
module.exports={inferenceOperation,serviceOperation,serviceInference,serviceFailure,groomingCallOutcome,resumeGrooming,retainedGroomingResume};
