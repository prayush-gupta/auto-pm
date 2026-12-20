const {randomUUID} = require('node:crypto');
const {setTimeout: delay} = require('node:timers/promises');
const {fetch}=require('./http-client.cjs');
const tracing = require('./tracing.cjs');
const {hash}=require('./planning-modes.cjs');
const {executionPolicy,readModelStream,createRepetitionDetector}=require('./model-stream.cjs');
const capacity=require('./profile-capacity.cjs');
const disposition=(code,message)=>Object.assign(Error(message),{code});

const library=require('./local-library.cjs');
const llama=require('./llama-runtime.cjs');
const endpoints = {chat:'/api/chat', generate:'/api/generate', embed:'/api/embed'};
const completed=(kind,result)=>kind==='embed'?Array.isArray(result?.embeddings):result?.done===true;
const metrics = value => [
  value.load_duration, value.prompt_eval_duration, value.eval_duration,
  value.total_duration, value.prompt_eval_count, value.eval_count,
].map(number => Number.isSafeInteger(number) && number >= 0 ? number : null);

function createBroker(pool, settings, {fetcher=fetch, retainResults=false,
  heartbeatPool=pool, streaming=false, modelPolicies={},llamaRuntime=llama,closedTransport,secretStore}={}) {
  const closed=require('./closed-model-broker.cjs').create({pool,settings,retainResults,streaming,...(closedTransport?{transport:closedTransport}:{}),...(secretStore?{secrets:secretStore}:{})});
  // Only live requests can claim the lane. Rows left by a stopped process cannot block dispatch.
  const waiting=new Set();
  const laneIds=['local','local-2','local-3','local-4'];
  const concurrency=()=>settings().modelParallelism??1;
  // Ownership must expire even when inference waiting is unlimited.
  const leaseSeconds=()=>require('./timeout-policy.cjs').seconds('model.laneLease')??300;
  async function lockLanes(db){
    return (await db.query("SELECT * FROM pm_planning.model_lanes WHERE lane_id=ANY($1::text[]) ORDER BY lane_id FOR UPDATE",[laneIds])).rows;
  }

  async function transaction(action) {
    const db=await pool.connect();
    try {
      await db.query('BEGIN');
      const result=await action(db);
      await db.query('COMMIT');
      return result;
    } catch (error) {
      await db.query('ROLLBACK');
      throw error;
    } finally {
      db.release();
    }
  }

  async function quarantineExpired(db) {
    const {rows}=await db.query(`UPDATE pm_planning.model_lanes l SET state='quarantined',
      quarantined_at=now(),updated_at=now(),recovery_evidence=NULL
      WHERE lane_id=ANY($1::text[]) AND state IN ('owned','quarantined') AND (lease_until <= clock_timestamp() OR
          (lease_until='infinity'::timestamptz AND coalesce(heartbeat_at,updated_at)<clock_timestamp()-($2 * interval '1 second')))
        AND EXISTS(SELECT 1 FROM pm_planning.llm_calls c WHERE c.id=l.current_call_id AND c.status='running')
      RETURNING current_call_id,generation`,[laneIds,leaseSeconds()]);
    for(const lane of rows)await db.query(`UPDATE pm_planning.llm_calls SET status='uncertain',error_code='lease_expired',
      finished_at=now() WHERE id=$1`,[lane.current_call_id]);
    return rows[0];
  }

  async function maintain() {
    return transaction(async db => {
      await lockLanes(db);
      const expired=await quarantineExpired(db);
      await db.query("UPDATE pm_planning.llm_calls SET status='uncertain',finished_at=clock_timestamp(),error_code='closed_worker_expired',provider_error='Closed inference worker ended without a confirmed result. No request was resent.' WHERE provider='openai_compatible' AND status IN ('queued','running') AND dispatch_expires_at<clock_timestamp()");
      if(retainResults)await db.query('DELETE FROM pm_planning.llm_results WHERE expires_at<=clock_timestamp()');
      return expired;
    });
  }

  async function claim(id, requiredGeneration,primaryOnly=false) {
    return transaction(async db => {
      const lanes=await lockLanes(db);
      if(await quarantineExpired(db)||lanes.some(l=>l.state==='quarantined'))return {quarantined:true};
      const primary=lanes.find(l=>l.lane_id==='local');
      if(requiredGeneration!==undefined&&String(primary.generation)!==String(requiredGeneration))return {fenceChanged:true};
      if(lanes.filter(l=>l.state==='owned').length>=concurrency())return null;
      // Retained operations retain their existing primary-lane recovery contract.
      const lane=lanes.filter(l=>(requiredGeneration===undefined&&!primaryOnly)||l.lane_id==='local').slice(0,concurrency()).find(l=>l.state==='idle');
      if(!lane)return null;
      const {rows:[next]}=await db.query(`SELECT id,requested_model,to_jsonb(c)->'local_binding' AS binding FROM pm_planning.llm_calls c WHERE id=$1 AND status='queued'`,[id]);
      if(!next)throw Error('Queued inference is no longer available');
      // Avoid loading different models together on a shared GPU.
      const incompatible=await db.query(`SELECT 1 FROM pm_planning.llm_calls WHERE lane_id=ANY($1::text[])
        AND status='running' AND (requested_model<>$2 OR $3 OR
          to_jsonb(llm_calls)->'local_binding'->>'runtime'='llama.cpp') LIMIT 1`,[laneIds,next.requested_model,next.binding?.runtime==='llama.cpp']);
      if(incompatible.rowCount)return null;
      if(primary.residency_policy==='pinned'&&primary.pinned_model!==next.requested_model)return {pinned:true};
      const owner=randomUUID();
      await db.query('UPDATE pm_planning.llm_calls SET lane_id=$2 WHERE id=$1',[id,lane.lane_id]);
      const {rows:[lease]}=await db.query(`UPDATE pm_planning.model_lanes SET state='owned',generation=generation+1,
        owner_token=$1,current_call_id=$2,lease_until=CASE WHEN $3::double precision IS NULL THEN 'infinity'::timestamptz ELSE clock_timestamp()+($3 * interval '1 second') END,
        heartbeat_at=clock_timestamp(),updated_at=clock_timestamp() WHERE lane_id=$4 RETURNING generation`,[owner,id,leaseSeconds(),lane.lane_id]);
      await db.query("UPDATE pm_planning.llm_calls SET status='running',started_at=now() WHERE id=$1",[id]);
      const resident=require('./timeout-policy.cjs').seconds('model.residentIdle');
      return {...lease,owner,laneId:lane.lane_id,keepAlive:primary.residency_policy==='pinned'||resident===null?-1:resident};
    });
  }

  async function saveCheckpoint(id,lease,checkpoint){
    return transaction(async db=>{
      const active=await db.query(`SELECT 1 FROM pm_planning.model_lanes
        WHERE state='owned' AND owner_token=$1 AND generation=$2
          AND current_call_id=$3 AND lease_until>clock_timestamp() FOR UPDATE`,[lease.owner,lease.generation,id]);
      if(!active.rowCount)throw disposition('MODEL_LANE_FENCE_LOST','The model lane lease expired');
      await db.query(`INSERT INTO pm_planning.llm_checkpoints
        (call_id,generation,sequence,content,estimated_tokens,state,last_stream_activity_at,last_novel_content_at,termination_reason)
        VALUES ($1,$2,1,$3,$4,$5,$6,$7,$8)
        ON CONFLICT (call_id) DO UPDATE SET sequence=llm_checkpoints.sequence+1,content=EXCLUDED.content,
          estimated_tokens=EXCLUDED.estimated_tokens,state=EXCLUDED.state,saved_at=clock_timestamp(),
          last_stream_activity_at=EXCLUDED.last_stream_activity_at,last_novel_content_at=EXCLUDED.last_novel_content_at,
          termination_reason=EXCLUDED.termination_reason`,
      [id,lease.generation,checkpoint.content,checkpoint.tokens,checkpoint.state,checkpoint.activity,checkpoint.novel,checkpoint.reason]);
    });
  }

  async function finish(id, lease, result, uncertain, errorCode, evidence=null, retain=false, expectedState=evidence?'quarantined':'owned') {
    return transaction(async db => {
      const released=await db.query(`UPDATE pm_planning.model_lanes SET state=$3,
        owner_token=NULL,current_call_id=CASE WHEN $3='idle' THEN NULL ELSE current_call_id END,
        lease_until=NULL,quarantined_at=CASE WHEN $3='idle' THEN NULL ELSE now() END,
        recovery_evidence=$5,updated_at=now()
        WHERE owner_token=$1 AND generation=$2 AND current_call_id=$4
          AND state=$6`,
      [lease.owner,lease.generation,uncertain?'quarantined':'idle',id,evidence,expectedState]);
      if (!released.rowCount) return false;
      const retained=retain&&!uncertain&&!errorCode;
      await db.query(`UPDATE pm_planning.llm_calls SET status=$2,finished_at=clock_timestamp(),error_code=$3,
        actual_model=$4,load_ns=$5,prompt_eval_ns=$6,eval_ns=$7,total_ns=$8,prompt_tokens=$9,completion_tokens=$10,
        result_ref=CASE WHEN $11 THEN call_key ELSE result_ref END
        WHERE id=$1`,
      [id,uncertain?'uncertain':errorCode?'failed':'succeeded',errorCode,result?.model??null,...metrics(result??{}),retained]);
      if(retained){
        await db.query(`INSERT INTO pm_planning.llm_results(call_key,operation_id,result,created_at,expires_at)
          SELECT call_key,operation_id,$2,finished_at,${require('./timeout-policy.cjs').sqlExpiry('model.resultRetention')} FROM pm_planning.llm_calls WHERE id=$1`,
        [id,result]);
        await db.query(`UPDATE pm_planning.operations o SET status='succeeded',finished_at=c.finished_at
          FROM pm_planning.llm_calls c WHERE c.id=$1 AND c.operation_id=o.id`,[id]);
      }
      return true;
    });
  }

  async function recoverFromResponse(kind, id, lease, result, url, retain, callKey) {
    if (!completed(kind,result)) return false;
    try {
      const response=await fetcher(url+'/api/ps',{redirect:'error'});
      if (!response.ok || !Array.isArray((await response.json()).models)) return false;
    } catch {
      return false;
    }
    return finish(id,lease,result,false,null,{
      type:'terminal_response',call_key:callKey,generation:lease.generation,observed_at:new Date().toISOString(),
    },retain);
  }

  async function fenceForUnload(id,lease){
    const multi=await transaction(async db=>{
      const lanes=await lockLanes(db);
      await db.query(`UPDATE pm_planning.model_lanes SET state='quarantined',quarantined_at=now(),recovery_evidence=NULL
        WHERE owner_token=$1 AND generation=$2 AND current_call_id=$3 AND state='owned'`,[lease.owner,lease.generation,id]);
      return true;
    });
    if(multi){
      const deadline=require('./timeout-policy.cjs').deadline('model.unload');
      for(;;){
        const peers=await pool.query(`SELECT 1 FROM pm_planning.model_lanes WHERE lane_id=ANY($1::text[])
          AND state='owned' AND current_call_id<>$2`,[laneIds,id]);
        if(!peers.rowCount)break;
        if(Date.now()>=deadline)return false;
        await delay(200);
      }
    }
    return true;
  }

  async function confirmModelUnload(url, model) {
    const canonical=name=>{
      const short=name.replace(/^registry\.ollama\.ai\/(?:library\/)?/,'').replace(/^library\//,'');
      return short.split('/').at(-1).includes(':')?short:short+':latest';
    };
    const target=canonical(model);
    const listModels=async()=>{
      const response=await fetcher(url+'/api/ps',{redirect:'error'});
      const data=response.ok?await response.json():null;
      if(!Array.isArray(data?.models)||data.models.some(item=>typeof item?.name!=='string'))
        throw Error('Ollama runner inventory unavailable');
      return data.models;
    };
    try{
      const loaded=await listModels();
      const matches=loaded.filter(item=>canonical(item.name)===target);
      if(loaded.length&&!matches.length)return false;
      const digests=new Set(matches.map(item=>item.digest).filter(Boolean));
      const response=await fetcher(url+'/api/generate',{
        method:'POST',redirect:'error',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({model,keep_alive:0,stream:false}),
      });
      const data=response.ok?await response.json():null;
      if(data?.done!==true||data.done_reason!=='unload')return false;
      for(;;){
        const models=await listModels();
        if(!models.some(item=>canonical(item.name)===target||digests.has(item.digest)))return true;
        await delay(400);
      }
    }catch{}
    return false;
  }

  async function infer(kind, body, {role=kind, operationId=null,
    ollamaUrl=settings().ollamaUrl, signal, identity, beforeDispatch, dispatchBy=Infinity, requiredGeneration,isTest=false,projectId,selectInput,taskLimits,expectedLocalBinding,ignoreEstimate,summarizeContext,replacement}={}) {
    dispatchBy=require('./timeout-policy.cjs').deadline('model.dispatch');
    signal=require('./project-control.cjs').signal(signal);
    signal?.throwIfAborted();
    const path=endpoints[kind];
    if (!path || typeof body?.model!=='string' || !body.model
      || /^(?:openrouter:)|(?:-cloud|:cloud)$/i.test(body.model)) {
      throw Error('Invalid local inference request');
    }
    const deadlineError=()=>disposition('reconciliation_required','Inference dispatch deadline elapsed');
    if(Date.now()>=dispatchBy)throw deadlineError();
    const id=randomUUID();
    require('./live-desk-model.cjs').bindExecution(id);
    const requestHash=hash({kind,body});
    if(identity&&!retainResults)throw disposition('replay_unavailable','Result replay is disabled');
    const callKey=identity?hash([operationId,identity.stepKey,identity.attempt]):id;
    const insert=`INSERT INTO pm_planning.llm_calls
      (id,call_key,lane_id,role,requested_model,provider,status,attempt,request_hash,operation_id,project_id,is_test)
      VALUES ($1,$2,'local',$3,$4,'ollama','queued',$5,$6,$7,$8,$9)`;
    const values=[id,callKey,role,body.model,identity?.attempt??1,requestHash,operationId,identity?.projectId||projectId||tracing.projectId()||null,isTest];
    let pin=kind==='embed'?null:library.binding({...settings(),ollamaUrl},body.model);
    if(expectedLocalBinding&&hash(pin)!==expectedLocalBinding)throw Error('Approved local runtime changed.');
    async function enqueue(db,conflict=''){
      if(pin&&operationId){
        const owner=await db.query('SELECT 1 FROM pm_planning.operations WHERE id=$1 AND project_id IS NOT DISTINCT FROM $2 FOR UPDATE',[operationId,values[7]]);
        if(!owner.rowCount)throw disposition('scope_denied','Operation scope changed.');
        const prior=(await db.query(`SELECT to_jsonb(c)->'local_binding' AS binding,requested_model FROM pm_planning.llm_calls c
          WHERE operation_id=$1 AND (requested_model=$2 OR role=$3) AND provider='ollama' ORDER BY queued_at LIMIT 1`,[operationId,body.model,role])).rows[0];
        if(prior&&!replacement){
          if(prior.requested_model!==body.model)throw disposition('request_conflict','Operation model changed. Start a new operation.');
          pin=prior.binding||{runtime:'ollama',model:body.model,ollamaUrl};
        }
      }
      const inserted=await db.query(insert+conflict+" RETURNING to_jsonb(llm_calls) ? 'local_binding' AS can_pin",values);
      if(inserted.rowCount&&pin&&(pin.runtime==='llama.cpp'||pin.id||inserted.rows?.[0]?.can_pin)){
        if(!pin.id&&pin.runtime==='ollama'&&settings().inferenceRuntime&&!pin.revision)
          pin.revision=await require('./agent-models.cjs').requireInstalledModel(body.model,{ollamaUrl:pin.ollamaUrl},undefined,fetcher,signal);
        await db.query('UPDATE pm_planning.llm_calls SET local_binding=$2 WHERE id=$1',[id,pin]);
      }
      return inserted;
    }
    if(identity){
      const admitted=await transaction(async db=>{
        const owner=await db.query(`SELECT 1 FROM pm_planning.operations WHERE id=$1 AND project_id=$2
          AND kind=$4 AND inference_actor=$3`,[operationId,identity.projectId,identity.actor,identity.kind??'workspace_inference']);
        if(!owner.rowCount)throw disposition('scope_denied','Operation does not belong to the caller');
        if(identity.replayOnly!==true){
          const inserted=await enqueue(db,' ON CONFLICT (call_key) DO NOTHING');
          if(inserted.rowCount)return {dispatch:true};
        }
        const {rows:[prior]}=await db.query(`SELECT c.status,c.request_hash,r.result FROM pm_planning.llm_calls c
          LEFT JOIN pm_planning.llm_results r ON r.call_key=c.result_ref AND r.operation_id=c.operation_id
            AND r.expires_at>clock_timestamp()
          WHERE c.call_key=$1 AND c.operation_id=$2`,[callKey,operationId]);
        if(!prior)throw disposition('reconciliation_required','No retained call for this operation step');
        if(prior.request_hash!==requestHash)throw disposition('request_conflict','Request changed for this call key');
        if(['queued','running'].includes(prior.status))throw disposition('in_progress','Call is in progress');
        if(prior.status==='succeeded'&&prior.result!=null)return {result:prior.result};
        throw disposition('reconciliation_required','Call outcome or retained result requires reconciliation');
      });
      if(!admitted.dispatch)return admitted.result;
    }else{
      if(operationId||pin?.id||pin?.runtime==='llama.cpp')await transaction(db=>enqueue(db));
      else await pool.query(insert,values);
    }
    const cpp=pin?.runtime==='llama.cpp';
    if(pin)ollamaUrl=pin.ollamaUrl;
    let lease,outbound=body,item,data;
    // Only the pinned server can render its template. Keep a finite pre-load
    // envelope and enforce the full token budget before generation.
    const tokenize=cpp&&typeof llamaRuntime.promptTokens==='function';
    let budget;
    const prepare=async()=>kind==='embed'?{body}:(tokenize?capacity.prepare:capacity.admit)(
      await capacity.resolve({model:body.model},{...settings(),ollamaUrl},{fetcher,signal}),body,{role,selectInput,ignoreEstimate,summarizeContext,taskLimits:await taskLimits?.()},
    );
    try {
      await beforeDispatch?.();
      if(cpp)await library.verify(pin,fetcher,signal);
      ({body:outbound,budget}=await prepare());
      if(tokenize&&!ignoreEstimate&&capacity.estimate(outbound,budget)>budget.contextTokens*16)capacity.check(budget,outbound);
      signal?.throwIfAborted();
      waiting.add(id);
      while (!lease) {
        signal?.throwIfAborted();
        if(Date.now()>=dispatchBy)throw deadlineError();
        if(waiting.values().next().value===id)lease=await claim(id,requiredGeneration,Boolean(identity));
        if(lease?.fenceChanged)throw disposition('reconciliation_required','Recovered lane fence changed before dispatch');
        if (lease?.quarantined) throw Object.assign(Error('Model lane is quarantined'),{code:'MODEL_LANE_QUARANTINED'});
        if (lease?.pinned) throw Error('Requested model differs from the pinned model');
        if (lease) break;
        await delay(150,undefined,{signal});
      }
    } catch (error) {
      await pool.query("UPDATE pm_planning.llm_calls SET status='failed',finished_at=now(),error_code=$2 WHERE id=$1 AND status='queued'",
        [id,signal?.aborted?'cancelled_before_dispatch':'not_dispatched']);
      if(!signal?.aborted&&error instanceof Error&&!error.disposition)error.disposition='not_dispatched';
      throw error;
    } finally {
      waiting.delete(id);
    }
    if(signal?.aborted||Date.now()>=dispatchBy){
      await finish(id,lease,null,false,signal?.aborted?'cancelled_before_dispatch':'retry_deadline_elapsed');
      if(!signal?.aborted)throw deadlineError();
      signal.throwIfAborted();
    }
    const stream=streaming&&kind!=='embed';
    const policy=executionPolicy(modelPolicies[body.model]);
    const thinking=body.think??policy?.thinking;
    // Revalidate a queued call against the latest runtime configuration after
    // claiming the lane. A pre-dispatch budget failure cannot quarantine it.
    try{
      if(expectedLocalBinding)await beforeDispatch();
      if(cpp){
        item=await library.verify(pin,fetcher,signal);
        data=llama.request(kind,{...outbound,think:thinking},item,stream);
      }else if(pin?.revision)await require('./agent-models.cjs').requireInstalledModel(body.model,{ollamaUrl},pin.revision,fetcher,signal);
      const admitted=await prepare();
      budget=admitted.budget;
      if(cpp&&!tokenize)capacity.check(admitted.budget,{messages:data.messages,tools:data.tools,format:outbound.format});
      if(hash(admitted.body)!==hash(outbound))
        throw Object.assign(disposition('MODEL_CAPACITY_CHANGED','Capacity changed while queued. Review the configured limits and start a new attempt explicitly.'),{status:409,noRetry:true});
      signal?.throwIfAborted();
    }catch(error){
      await finish(id,lease,null,false,error.code||'not_dispatched');
      throw error;
    }
    const controller=new AbortController();
    const upstreamSignal=signal?AbortSignal.any([signal,controller.signal]):controller.signal;
    const modelDeadlineError=kind=>Object.assign(Error('Model '+kind+' deadline exceeded'),{code:kind==='idle'?'MODEL_IDLE_TIMEOUT':'MODEL_TIMEOUT'});
    const attemptTimer=require("./timeout-policy.cjs").timer("workspace.model-broker.deadline.1",()=>controller.abort(modelDeadlineError('wall')),policy?.attemptMs??900000);
    let idleTimer;
    const watchIdle=(delay,key)=>{clearTimeout(idleTimer);idleTimer=require('./timeout-policy.cjs').timer(key,()=>controller.abort(modelDeadlineError('idle')),delay);};
    watchIdle(policy?.firstActivityMs??180000,'model.firstActivity');
    const isRepetitive=createRepetitionDetector(policy?.repetitionWindowTokens);
    let checkpointTimer,pendingWrite,writeFailed=false,dirty=false,savedTokens=0;
    const checkpoint={content:'',tokens:0,state:'awaiting_activity',activity:null,novel:null,reason:null};
    async function flush(){
      if(pendingWrite)await pendingWrite;
      if(!dirty||writeFailed)return;
      dirty=false;
      const snapshot={...checkpoint};
      pendingWrite=saveCheckpoint(id,lease,snapshot).then(()=>{
        savedTokens=snapshot.tokens;
      }).catch(error=>{
        writeFailed=true;
        controller.abort(error);
      }).finally(()=>{pendingWrite=null;});
      await pendingWrite;
    }
    let renewing=false,heartbeatFailed=false;
    const renew=setInterval(async()=>{
      if(renewing)return;
      renewing=true;
      try {
        const renewed=await heartbeatPool.query(`UPDATE pm_planning.model_lanes
          SET lease_until=CASE WHEN $3::double precision IS NULL THEN 'infinity'::timestamptz ELSE clock_timestamp()+($3 * interval '1 second') END,heartbeat_at=clock_timestamp()
          WHERE state IN ('owned','quarantined') AND owner_token=$1 AND generation=$2 AND lease_until>clock_timestamp()`,
        [lease.owner,lease.generation,leaseSeconds()]);
        heartbeatFailed=false;
        if (!renewed.rowCount) controller.abort(Error('Ollama model lane lease could not be renewed'));
      } catch(error) {
        // A transient connection error does not establish loss of ownership. Retry
        // within the existing lease. The fenced update rejects an expired lease.
        if(!heartbeatFailed)console.error('Model broker heartbeat failed',callKey,lease.generation,error.code||error.name);
        heartbeatFailed=true;
      } finally {
        renewing=false;
      }
    },15000);
    const tags={
      'autopm.operation_id':operationId,'autopm.call_key':callKey,'autopm.lane_generation':lease.generation,
      'gen_ai.operation.name':kind,'gen_ai.provider.name':pin?.runtime||'ollama','gen_ai.request.model':body.model,
    };
    if(budget?.estimation){
      tags['autopm.llm.input_tokens']=budget.estimatedInputTokens;
      tags['autopm.llm.input_estimation']=budget.estimation;
    }
    return tracing.timed((cpp?'llama.cpp':'Ollama')+' '+kind,tags,async()=>{
      let result,server;
      const started=performance.now();
      try {
        if(stream){
          checkpointTimer=setInterval(()=>void flush(),policy.checkpointMs);
        }
        require('./live-desk-model.cjs').begin();
        if(cpp)server=await llamaRuntime.start(item,outbound.options.num_ctx,upstreamSignal,fetcher);
        if(tokenize){
          let count=await llamaRuntime.promptTokens(server,data,fetcher,upstreamSignal);
          const fitting=require('./document-input.cjs');
          for(let pass=0;!ignoreEstimate&&summarizeContext!==false&&pass<3&&count>fitting.inputTarget(budget);pass++){
            const estimated=capacity.estimate({messages:data.messages,tools:data.tools,format:outbound.format},budget);
            const next=fitting.autoFit(budget,data,true,b=>count-estimated+capacity.estimate({messages:b.messages,tools:b.tools,format:outbound.format},budget));
            if(next===data)break;
            data=next;
            count=await llamaRuntime.promptTokens(server,data,fetcher,upstreamSignal);
          }
          require('./retry-budget.cjs').record(data,budget,count);
          const fitted=ignoreEstimate?{...budget,estimatedInputTokens:count,estimation:'llama_template_tokenizer'}:
            capacity.fitReply(budget,{messages:data.messages,tools:data.tools,format:outbound.format},role,count);
          data.max_tokens=fitted.outputTokens;
          const measurement=fitted;
          tags['autopm.llm.input_tokens']=measurement.estimatedInputTokens;
          tags['autopm.llm.input_estimation']=measurement.estimation;
          await beforeDispatch?.();
          upstreamSignal.throwIfAborted();
        }
        const response=cpp?null:await fetcher(ollamaUrl+path,{
          method:'POST',redirect:'error',signal:upstreamSignal,modelRequest:true,
          timeoutMs:policy?.attemptMs??900000,idleTimeoutMs:policy?.attemptMs??900000,
          headers:{'Content-Type':'application/json','X-AutoPM-Call-Key':callKey},
          body:JSON.stringify({...outbound,...(thinking!==undefined?{think:thinking}:{}),stream,keep_alive:lease.keepAlive}),
        });
        if(cpp||stream&&response.ok){
          const activity=({content,thinking})=>{
            watchIdle(content?policy.outputIdleMs:policy.reasoningIdleMs,content?'model.outputIdle':'model.reasoningIdle');
            checkpoint.activity=new Date();
            if((content||thinking)&&tags['autopm.llm.first_token_ms']===undefined)
              tags['autopm.llm.first_token_ms']=Math.round(performance.now()-started);
            const repeated=isRepetitive(content.slice(checkpoint.content.length));
            if(content!==checkpoint.content)checkpoint.novel=checkpoint.activity;
            checkpoint.content=content;
            checkpoint.tokens=Math.ceil((content.length+thinking.length)/4);
            checkpoint.state=content?'output':thinking?'reasoning':'awaiting_activity';
            dirty=true;
            if(checkpoint.tokens-savedTokens>=policy.checkpointTokens&&!pendingWrite)void flush();
            if(repeated){
              const error=disposition('OLLAMA_TOKEN_REPEAT',(cpp?'llama.cpp':'Ollama')+' repeated the same output across three token windows');
              controller.abort(error);
              throw error;
            }
          };
          result=cpp?await llamaRuntime.generate(server,data,kind,body.model,fetcher,upstreamSignal,stream?activity:()=>{},callKey):
            await readModelStream(response,kind,activity,upstreamSignal,Boolean(expectedLocalBinding));
          if(cpp){
            result.total_duration=Math.round((performance.now()-started)*1e6);
            if(!await server.stop())throw Error('Cannot confirm llama-server exit.');
          }
          checkpoint.state='completed';
          checkpoint.reason=result.done_reason??'done';
          if(stream){dirty=true;await flush();}
          upstreamSignal.throwIfAborted();
        }else{
          const text=await response.text();
          if (!response.ok){
            if(response.status===500&&kind!=='embed'){
              let detail;
              try{detail=JSON.parse(text)?.error;}catch{}
              if(detail==='prediction aborted, token repeat limit reached')
                throw disposition('OLLAMA_TOKEN_REPEAT','Ollama stopped generation after repeated output tokens');
            }
            throw Error('Ollama returned HTTP '+response.status);
          }
          result=JSON.parse(text);
        }
        if(!completed(kind,result))throw Error('Ollama did not return a completed inference');
      } catch (error) {
        if(stream){
          clearInterval(checkpointTimer);
          checkpoint.state='interrupted';
          checkpoint.reason=upstreamSignal.reason?.code??error.code??(signal?.aborted?'cancelled':'stream_failed');
          dirty=true;
          await flush();
        }
        if(cpp&&!error.uncertain&&(!server||await server.stop())){
          const code=signal?.aborted?'upstream_cancelled':error.code||'llama_failed';
          const evidence={type:server?'llama_process_exit':'llama_not_running',call_key:callKey,generation:lease.generation};
          if(await finish(id,lease,null,false,code,evidence,false,'owned')||
             await finish(id,lease,null,false,code,evidence,false,'quarantined'))throw upstreamSignal.reason??error;
        }
        const recoverableAbort=error.code==='OLLAMA_TOKEN_REPEAT'||controller.signal.aborted||signal?.aborted;
        if(!cpp&&recoverableAbort&&await require('./project-control.cjs').withoutCancellation(async()=>await fenceForUnload(id,lease)&&await confirmModelUnload(ollamaUrl,body.model))){
          const errorCode=error.code==='OLLAMA_TOKEN_REPEAT'?'token_repeat_limit':
            signal?.aborted?'upstream_cancelled':stream?checkpoint.reason:'upstream_interrupted';
          const evidence={type:'verified_model_unload',call_key:callKey,model:body.model,
            generation:lease.generation,observed_at:new Date().toISOString()};
          if(await finish(id,lease,result,false,errorCode,evidence,false,'owned')||
             await finish(id,lease,result,false,errorCode,evidence,false,'quarantined'))throw upstreamSignal.reason??error;
        }
        if(await finish(id,lease,result,true,'upstream_termination_unconfirmed')||
          await finish(id,lease,result,true,'upstream_termination_unconfirmed',null,false,'quarantined')||
          (error.code==='OLLAMA_TOKEN_REPEAT'&&(await laneStatus()).state==='quarantined'))
          throw disposition('MODEL_LANE_QUARANTINED',
            'Model lane is quarantined. '+(upstreamSignal.reason?.message||error.message)+' ('+(cpp?'llama.cpp':'Ollama')+' termination could not be confirmed)');
        throw error;
      } finally {
        clearTimeout(attemptTimer);
        clearTimeout(idleTimer);
        if(stream){
          tags['autopm.llm.estimated_tokens']=checkpoint.tokens;
          tags['autopm.llm.stop_reason']=checkpoint.reason;
        }
        clearInterval(renew);
        clearInterval(checkpointTimer);
      }
      if (!await finish(id,lease,result,false,null,null,Boolean(identity)) &&
          (cpp||!await recoverFromResponse(kind,id,lease,result,ollamaUrl,Boolean(identity),callKey)))
        throw Error('Model lane fence lost');
      tags['gen_ai.response.model']=result?.model;
      tags['gen_ai.usage.input_tokens']=result?.prompt_eval_count;
      tags['gen_ai.usage.output_tokens']=result?.eval_count;
      return result;
    });
  }
  async function laneStatus() {
    const {rows}=await pool.query(`SELECT l.state,l.lane_id AS "laneId",l.generation::text,l.current_call_id AS "callId",
      l.quarantined_at AS "quarantinedAt",c.error_code AS "errorCode",c.status AS "callStatus",to_jsonb(c)->'local_binding'->>'runtime' AS runtime
      FROM pm_planning.model_lanes l LEFT JOIN pm_planning.llm_calls c ON c.id=l.current_call_id
      WHERE l.lane_id=ANY($1::text[]) ORDER BY CASE l.state WHEN 'quarantined' THEN 0 WHEN 'owned' THEN 1 ELSE 2 END,l.lane_id`,[laneIds]);
    return rows.length?{...rows[0],activeCalls:rows.filter(l=>l.callStatus==='running').length,parallelism:concurrency(),slots:rows}:{state:'unavailable'};
  }

  async function reopenLane(actor,{generation,callId,oldPids,newPid,confirmed},{hostVerified=false}={}) {
    if(typeof generation!=='string'||!/^\d{1,19}$/.test(generation)||
       typeof callId!=='string'||!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(callId)||
       !Array.isArray(oldPids)||(!hostVerified&&!oldPids.length)||oldPids.length>100||
       ![...oldPids,newPid].every(pid=>Number.isSafeInteger(pid)&&pid>0)||
       oldPids.includes(newPid)||confirmed!==true)
      throw Error('Enter the old Ollama process IDs and the new listener PID, and confirm recovery.');
    const lane=await laneStatus();
    const stale=()=>disposition('MODEL_LANE_CHANGED','The model lane changed. Check its status and try again.');
    if(lane.state!=='quarantined'||lane.generation!==generation||lane.callId!==callId||lane.activeCalls)throw stale();
    if(lane.runtime==='llama.cpp')throw Error('Confirm llama-server process exit with the operator before manual lane recovery.');
    const endpoint=settings().ollamaUrl;
    const response=await fetcher(endpoint+'/api/ps',{redirect:'error'})
      .catch(()=>null);
    const health=response?.ok?await response.json().catch(()=>null):null;
    if(!Array.isArray(health?.models)||health.models.length)
      throw Error('Ollama must respond with an empty model list. Keep inference clients paused and check the restarted listener.');
    if(settings().ollamaUrl!==endpoint)throw stale();
    const {rows:[reopened]}=await pool.query(`UPDATE pm_planning.model_lanes l
      SET state='idle',generation=l.generation+1,owner_token=NULL,current_call_id=NULL,
        lease_until=NULL,heartbeat_at=NULL,quarantined_at=NULL,updated_at=clock_timestamp(),
        recovery_evidence=$3::jsonb||jsonb_build_object('observed_at',clock_timestamp(),'reopened_generation',l.generation+1)
      FROM pm_planning.llm_calls c WHERE l.lane_id=ANY(ARRAY['local','local-2','local-3','local-4']) AND l.state='quarantined'
        AND l.generation::text=$1 AND l.current_call_id=$2 AND c.id=l.current_call_id AND c.status='uncertain'
      RETURNING l.state,l.generation::text`,
    [generation,callId,{type:hostVerified?'host_verified_process_tree_exit':'operator_attested_process_tree_exit',actor,call_id:callId,oldPids,newPid}]);
    if(!reopened)throw stale();
    return reopened;
  }

  async function observable(kind,body,options={}){
   const adapter=require('./live-desk-model.cjs');
   const projectId=options.identity?.projectId||options.projectId||require('./tracing.cjs').projectId();
   let provider='ollama';
   const retry=require('./model-retry.cjs'),bindings=require('./model-bindings.cjs');
   const original=body,originalOptions=options;
   const verifyLocal=(name,signal)=>require('./agent-models.cjs').requireInstalledModel(name,settings(),undefined,fetcher,signal);
   const pending=retry.takeAttempt(projectId);
   if(pending){
    options={...options,explicitRetry:true,ignoreEstimate:pending.ignoreEstimate};
    if(pending.replacement){
     options.replacement=options.testAssignment=pending.replacement;
     body={...body,model:pending.replacement.model,options:{...body.options,num_ctx:'auto'}};
    }
   }
   const dispatch=()=>retry.run(kind,body,{...options,projectId,verifyLocal},async(body,options)=>{
    if(options.replacement){
     // Keep the original workflow pin intact. Authorize a fresh binding on this attempt only.
     const originalPin=originalOptions.modelBinding||original._modelBinding;
     const verifyOriginal=async()=>{
      if(originalPin)await bindings.resolve(pool,settings(),projectId,options.role,{model:original.model,frozen:originalPin,testAssignment:originalOptions.testAssignment});
      if(originalOptions.expectedLocalBinding&&hash(library.binding(settings(),original.model))!==originalOptions.expectedLocalBinding)
       throw disposition('MODEL_BINDING_CHANGED','Approved local runtime changed.');
     };
     await verifyOriginal();
     const target=await bindings.resolve(pool,settings(),projectId,options.role,{model:body.model,testAssignment:options.replacement});
     if(target.provider!=='ollama'&&(options.localOnly||kind==='embed'))throw disposition('scope_denied','Local model required.');
     const pin=target.provider==='ollama'?library.binding(settings(),body.model):null;
     const check=options.beforeDispatch;
     options={...options,modelBinding:target,expectedLocalBinding:pin?hash(pin):undefined,
       beforeDispatch:async()=>{await check?.();await verifyOriginal();}};
     body={...body,_modelBinding:target};
    }
    const binding=kind==='embed'?{provider:'ollama'}:await require('./model-bindings.cjs').resolve(pool,settings(),projectId,options.role,{model:body.model,frozen:options.modelBinding||body._modelBinding,testAssignment:options.testAssignment,allowDeleted:!!options.identity});
    options={...options,summarizeContext:binding.summarizeContext};
    return binding.provider==='openai_compatible'?closed(kind,body,{...options,projectId},binding):infer(kind,body,{...options,projectId,beforeDispatch:async()=>{await options.beforeDispatch?.();if(options.isTest)await require('./agent-models.cjs').requireInstalledModel(body.model,settings());}});
   });
   // Resolution itself can fail (key missing). Instrument it so the desk shows
   // the same terminal error rather than silently hiding an unstarted call.
   if(adapter.active())return dispatch();
   if(kind!=='embed'&&projectId){const row=(await pool.query('SELECT content FROM pm_workspace.features WHERE id=$1',[projectId])).rows[0];provider=(options.testAssignment||require('./model-bindings.cjs').selected(row?.content?.settings,options.role,body.model))?.key_id?'openai_compatible':'ollama';}
   return adapter.instrument({projectId,kind,role:options.role,provider,structured:!!body.format,streaming,modelName:body.model},dispatch);
  }
  return Object.assign(observable,{maintain,laneStatus,reopenLane,streaming,retainedResults:retainResults});
}

module.exports={createBroker};
