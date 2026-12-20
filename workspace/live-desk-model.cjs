const {AsyncLocalStorage}=require('node:async_hooks'),{randomUUID}=require('node:crypto');
const {streamGuard}=require('./live-desk-contracts.cjs');
const context=new AsyncLocalStorage(),labels=new AsyncLocalStorage();let pool,recordingFailures=0;
function configure(db){pool=db;require('./live-desk-document-review.cjs').configure(db);}
function active(){return !!context.getStore();}
function bindExecution(id){context.getStore()?.bindExecution(id);}
function begin(){context.getStore()?.begin();}
function observe(content,metadata){return context.getStore()?.observe(content,metadata);}
async function instrument({projectId,role='agent',kind,structured=false,streaming=true,modelName,provider='ollama'},fn){
 if(require('./live-desk-document-review.cjs').active())return fn();
 if(!pool||!projectId||kind==='embed')return fn();
 const id=randomUUID(),activity_id='model:'+id;let index=0,previous='',pending='',begun=false,executionId=null,queued=0,chain=Promise.resolve(),failed=false;
 const gate=provider==='ollama'?require('./live-desk-output.cjs').outputGate(modelName):{read:text=>text,status:()=>({withheld:false})};
 const groomingPreview=structured&&['groom','regroom'].includes(role);
 const outbox=require('./live-desk-outbox.cjs');
 const emit=(type,payload={})=>{
  const label=labels.getStore(),scope=typeof label==='object'?label:{};
  const envelope={event_uid:id+':'+index,project_id:projectId,activity_id,execution_id:executionId,epic_id:scope.epic_id,story_id:scope.story_id,work_package_id:scope.work_package_id,source:provider==='ollama'?'ollama':'workspace',type,agent_id:role,invocation_id:id,output_id:id,chunk_index:index++,payload:{provider,...payload,...(scope.detail&&['execution.queued','model.output.started'].includes(type)?{summary:scope.detail+'\n'+(payload.summary||'')}:{}),...(label?{activity_label:typeof label==='string'?label:scope.label}:{})}};
  queued++;chain=chain.then(()=>process.env.AUTO_PM_LIVE_OUTBOX_DIR?require('./live-desk-spool.cjs').append(envelope):outbox.enqueue(pool,envelope)).catch(()=>{failed=true;recordingFailures++;console.error('Live activity recording degraded');}).finally(()=>queued--);
 };
 const flush=()=>{while(pending){const text=pending.slice(0,8192);pending=pending.slice(8192);emit('model.output.delta',{text,content_kind:'text'});}};
 const guard=streamGuard(text=>{pending+=text;if(pending.length>=8192)flush();});
 const timer=setInterval(flush,200);timer.unref();
 emit('execution.queued',{summary:provider==='ollama'?'Waiting for local model availability.':'Waiting for provider response.'});
 const start=()=>{if(begun)return;begun=true;dispatched=Date.now();emit('model.output.started',{model_name:modelName,summary:!streaming?'This integration returns completed output only; live tokens are unavailable.':groomingPreview?'Draft grooming fields appear as they are generated. Validation and publication follow separately.':structured?'Generating a structured deliverable. Output preview will be available after validation.':'Preparing local generation; file changes are recorded separately.'});};
 const started=Date.now();
 let dispatched,firstOutput;
 const state={bindExecution(id){executionId=id;emit('execution.queued',{summary:provider==='ollama'?'Waiting for local model availability.':'Waiting for provider response.'});},begin:start,observe(content,metadata){start();if(content&&firstOutput===undefined)firstOutput=Date.now();if(typeof content!=='string'||(structured&&!groomingPreview))return;const safe=groomingPreview?require('./live-desk-grooming-preview.cjs').preview(content):gate.read(content,metadata);if(!safe.startsWith(previous))return;const delta=safe.slice(previous.length);previous=safe;guard.push(delta);if(queued>=128)return chain;}};
 try{
  const result=await require('./telemetry.cjs').withSpan('autopm.model.invocation',{
   'autopm.project.id':projectId,'autopm.model.role':role,'autopm.model.provider':provider
  },async span=>{
   try{return await context.run(state,fn);}
   finally{
    if(dispatched!==undefined)span.setAttribute('autopm.dispatch.wait_ms',dispatched-started);
    if(firstOutput!==undefined)span.setAttribute('autopm.first_output_ms',firstOutput-dispatched);
   }
  });
  if((!structured||groomingPreview)&&previous.length===0){const content=result.message?.content??result.response;if(typeof content==='string')state.observe(content,{model:result.model,reasoning_separate:!!result.message?.thinking});}
  guard.finish();flush();emit(result.done_reason==='length'?'model.output.interrupted':'model.output.completed',{model_name:result.model,elapsed_ms:Date.now()-started,output_tokens:result.eval_count,tokens_per_second:result.eval_duration>0?result.eval_count/(result.eval_duration/1e9):undefined,summary:gate.status().withheld&&!structured?'Output preview was withheld because a final-response boundary could not be verified. Review the validated deliverable in its application.':result.done_reason==='length'?'The output limit was reached. This proposed output is incomplete; the workflow must decide whether to retry.':structured?(previous?'Draft generation finished. Validation and publication are separate.':'Generation finished without a readable preview. Validation and publication are separate.'):'Proposed output generated. This does not confirm a file write.'});
  await chain;if(!failed)await (process.env.AUTO_PM_LIVE_OUTBOX_DIR?require('./live-desk-spool.cjs').drain(pool):outbox.drain(pool,{limit:100})).catch(()=>{});return result;
 }catch(error){guard.finish();flush();if(error.providerError||error.noRetry)emit('model.output.failed',{error:error.message,code:error.code,summary:error.message,text:error.message,content_kind:'text'});else emit('model.output.interrupted',{summary:'Generation stopped before completion. Partial proposed output is retained; review the affected work before retrying.'});await chain;throw error;}
 finally{clearInterval(timer);}
}
module.exports={withActivity:(label,fn)=>labels.run(label,fn),configure,instrument,observe,active,begin,bindExecution,status:()=>({degraded:recordingFailures>0,failed_records:recordingFailures})};
