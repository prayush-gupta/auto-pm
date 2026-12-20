'use strict';
const {randomUUID}=require('node:crypto');
const {definition,hash,signature,fingerprint,assertSupported}=require('./catalog.cjs');
const {createRepository}=require('./repository.cjs');
const {assemble,inferValidated,validateOutput}=require('./assemble.cjs');
const {schemaFor}=require('./fixtures.cjs');
const {fetch}=require('../http-client.cjs');
const capacity=require('../profile-capacity.cjs');
const {registry:installed,releaseId}=require('./contracts.cjs');
const {createLifecycle}=require('./lifecycle.cjs');
async function modelFor(pool,project,key,settings,frozen,entryOverride){
 const p=(await pool.query('SELECT content FROM pm_workspace.features WHERE id=$1',[project])).rows[0];if(!p)throw Error('Project authority unavailable.');
 const entry=entryOverride||definition(key),id=frozen?.id||require('../services.cjs').selectLocalChatModel(p.content.settings,entry.role);
 const binding=await require('../model-bindings.cjs').resolve(pool,settings,project,entry.role,{model:id});
 let identity;
 if(binding.provider==='openai_compatible'){
  if(frozen){require('../model-bindings.cjs').assertSame({...frozen,model:frozen.id},binding);return frozen;}
  const {model,key_id,base_url,configuration_revision,provider}=binding;
  identity={id:model,key_id,base_url,configuration_revision,provider};
 }else{
  if(frozen?.provider==='openai_compatible')throw Object.assign(Error('The frozen closed model configuration changed. Restart with current configuration.'),{code:'PROMPT_RESTART_REQUIRED',status:409});
  const response=await fetch(settings.ollamaUrl+'/api/tags',{redirect:'error'});if(!response.ok)throw Error('Local model inventory unavailable.');
  const tags=await response.json(),model=tags.models?.find(m=>!m.remote_model&&!m.remote_host&&(m.name===id||m.name===id+':latest'));
  if(!model?.digest)throw Error('Installed model digest unavailable.');
  if(frozen){if(model.digest!==frozen.digest)throw Object.assign(Error('The frozen model digest is no longer installed. Restart with current configuration.'),{status:409,code:'PROMPT_RESTART_REQUIRED'});return frozen;}
  identity={id:model.name,digest:model.digest};
 }
 const execution=require('../public/execution-settings.js').expand(settings.executionSettings,p.content.settings?.executionSettings);
 const phase=entry.role==='reviewer'?'review':entry.role==='architecture'?'architecture':['backlog','writer'].includes(entry.role)?'writer':null;
 const requested={
  contextTokens:(phase?execution[phase+'ContextTokens']:undefined)??execution.contextTokens??entry.contextTokens,
  outputTokens:(phase?execution[phase+'OutputTokens']:undefined)??execution.outputTokens??entry.outputTokens,
 };
 const limits=capacity.limits(await capacity.resolve({...binding,model:identity.id},settings),requested);
 return {...identity,contextTokens:limits.contextTokens,outputTokens:limits.outputTokens,capacity:limits,temperature:entry.role==='backlog'?.15:.1,thinking:false};
}
async function resolve(pool,project,key,model,{registry=installed,now}={}){
 const lifecycle=createLifecycle(pool,{registry,now}),production=await lifecycle.productionEntry(pool,key);
 const repo=createRepository(pool),head=await repo.head(pool,project,key);
 const revision=head.active?await repo.revision(pool,project,key,head.active):null;
 const parent=await require('./system.cjs').inherited(pool,head,key,production);
 const selected=revision||parent,entry=selected.compatibility===signature(production)?production:registry.compatible(key,selected.compatibility);
 if(!selected.instructions||!entry)throw Object.assign(Error('Project prompt needs contract revalidation. Move to latest compatible and retest.'),{code:'PROMPT_REVALIDATION_REQUIRED',status:409});
 await lifecycle.assertExecutable(pool,key,entry);
 const instructions=revision?.instructions||parent.instructions,fp=fingerprint(entry,instructions,model);
 if(revision?head.active_fingerprint!==fp:!(await pool.query('SELECT 1 FROM pm_prompts.baselines WHERE fingerprint=$1 AND key=$2',[fp,key])).rowCount)
  throw Object.assign(Error('This prompt and model require qualification. Open Agent prompts and run revalidation.'),{code:'PROMPT_REVALIDATION_REQUIRED',status:409});
 return {key,instructions,releaseId:releaseId(entry),revision:head.active||parent.revision,origin:revision?'project':parent.origin,compatibility:signature(entry),contractVersion:entry.contractVersion,builderVersion:entry.builderVersion,rulesVersion:entry.rulesVersion,protectedRules:entry.rules,fingerprint:fp,model};
}
async function snapshot(pool,project,operation,key,model,options={}){
 const prior=(await pool.query('SELECT configuration FROM pm_prompts.operations WHERE project_id=$1 AND operation_id=$2 AND key=$3',[project,operation,key])).rows[0];
 if(prior){const s=prior.configuration,entry=(options.registry||installed).snapshot(s);await createLifecycle(pool,options).assertExecutable(pool,key,entry);if(hash(s.model)!==hash(model))throw Object.assign(Error('The frozen model configuration changed. Restart with current configuration.'),{status:409,code:'PROMPT_RESTART_REQUIRED'});return s;}
 const configuration=await resolve(pool,project,key,model,options);
 await pool.query('INSERT INTO pm_prompts.operations(project_id,operation_id,key,configuration,provenance) VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING',[project,operation,key,configuration,{}]);
 // Another process may have won admission; always return the stored snapshot.
 return (await pool.query('SELECT configuration FROM pm_prompts.operations WHERE project_id=$1 AND operation_id=$2 AND key=$3',[project,operation,key])).rows[0].configuration;
}
async function admit(pool,project,operation,key,settings,options={}){
 const prior=(await pool.query('SELECT configuration FROM pm_prompts.operations WHERE project_id=$1 AND operation_id=$2 AND key=$3',[project,operation,key])).rows[0];
 const registry=options.registry||installed,production=await createLifecycle(pool,options).productionEntry(pool,key),repo=createRepository(pool),head=await repo.head(pool,project,key);
 const selected=head.active?await repo.revision(pool,project,key,head.active):await require('./system.cjs').inherited(pool,head,key,production);
 const entry=selected?.compatibility===signature(production)?production:registry.compatible(key,selected?.compatibility)||production;
 const model=await modelFor(pool,project,key,settings,prior?.configuration?.model,entry),config=await snapshot(pool,project,operation,key,model,options);
 // A simultaneous admission may have stored a different configuration first.
 if(hash(model)!==hash(config.model))await modelFor(pool,project,key,settings,config.model);
 return config;
}
async function executeRequest(args){
 const row=(await args.pool.query('SELECT content FROM pm_workspace.features WHERE id=$1',[args.project])).rows[0];
 return require('../document-input.cjs').policy.run(row?.content?.settings?.summarizeContext!==false,()=>executeScoped(args));
}
async function executeScoped({pool,project,key,operation,settings,collect,checkAccess,infer,owner,registry=installed,now,manualRetry}){
 if(key.startsWith('groom.'))infer=require('../grooming-sanitize.cjs').wrap(infer);
 const lifecycle=createLifecycle(pool,{registry,now});
 await checkAccess();const config=await admit(pool,project,operation,key,settings,{registry,now}),model=config.model,entry=registry.snapshot(config);
 // Never accept caller-supplied evidence or reuse retrieved bodies on resume.
 const rawContext=await collect(config);await checkAccess();
 const evidenceFresh=async()=>{await checkAccess();await modelFor(pool,project,key,settings,model,entry);if(key==='groom.story'&&rawContext.checkCollectedCurrent){await rawContext.checkCollectedCurrent();return;}const current=await collect(config);if(hash(current)!==hash(rawContext))throw Object.assign(Error('Evidence changed during extraction. Restart with current evidence.'),{status:409,code:'PROMPT_EVIDENCE_CHANGED'});};
 const context=key==='groom.story'?await require('../grooming-evidence.cjs').consolidate({context:rawContext,model,infer,checkAccess:evidenceFresh,fits:candidate=>{try{const schema=require('./assemble.cjs').implementation(entry).schemaFor(key,candidate);const request=assemble({key,instructions:config.instructions,context:candidate,schema,model,entry,protectedRules:config.protectedRules});return model.capacity?true:request.estimatedTokens+Math.min(4096,model.outputTokens)+2048<model.contextTokens;}catch(error){if(['PROMPT_CONTEXT_LIMIT','PROFILE_INPUT_TOO_LARGE'].includes(error.code))return false;throw error;}}}):rawContext;
 let schema=require('./assemble.cjs').implementation(entry).schemaFor(key,context);if(context.final_story_input)schema=require('../context-pipeline/contract.cjs').schema(schema);
 const prepared=require('./assemble.cjs').prepareRetry({key,instructions:config.instructions,context,schema,model,entry,protectedRules:config.protectedRules},project,manualRetry);
 const assembled=prepared.preview;
 infer=prepared.infer(infer);
 if(key==='groom.story')assembled.contextHash=hash(rawContext);
 const repo=createRepository(pool);
 const reusable=await repo.transaction(async db=>{
  await repo.lock(db,project,operation+':'+key);
  const previous=(await db.query('SELECT provenance,state,result,reuse_result,reuse_context_hash,successor_id FROM pm_prompts.operations WHERE project_id=$1 AND operation_id=$2 AND key=$3',[project,operation,key])).rows[0];
  if(previous.successor_id)throw Object.assign(Error('This operation was restarted. Resume its successor.'),{status:409,code:'PROMPT_OWNER_CHANGED'});
  if(previous.state==='running')throw Object.assign(Error('This prompt operation is already running. A stopped worker requires an explicit restart.'),{status:409,code:'PROMPT_IN_PROGRESS'});
  if(previous.provenance?.contextHash&&previous.provenance.contextHash!==assembled.contextHash)throw Object.assign(Error('Evidence changed since the previous attempt. Restart this operation.'),{status:409,code:'PROMPT_RESTART_REQUIRED'});
  await db.query("UPDATE pm_prompts.operations SET provenance=$4,state='running',owner_token=$5 WHERE project_id=$1 AND operation_id=$2 AND key=$3",[project,operation,key,{...assembled.provenance,contextHash:assembled.contextHash},owner]);
  return previous.state==='succeeded'?previous.result:previous.reuse_context_hash===assembled.contextHash?previous.reuse_result:null;
 });
 const fresh=async()=>{
  await checkAccess();await modelFor(pool,project,key,settings,model,entry);await lifecycle.assertExecutable(pool,key,entry);if(key==='groom.story'&&rawContext.checkCollectedCurrent){await rawContext.checkCollectedCurrent();return;}const current=await collect(config);if(hash(current)!==hash(rawContext))throw Object.assign(Error('Evidence changed during inference. Restart with current evidence.'),{status:409,code:'PROMPT_EVIDENCE_CHANGED'});
 };
 let result;
 if(reusable){await fresh();result={output:validateOutput(key,JSON.parse(reusable.message.content),context,schema,entry)};}
 else try{result=await inferValidated({key,instructions:config.instructions,context,schema,model:prepared.model,entry,protectedRules:config.protectedRules,infer:key.startsWith('groom.')?request=>require('../grooming-activity.cjs').run(rawContext,key,()=>infer(request),{attempt:request.attempt}):infer,checkAccess:context.final_story_input?checkAccess:fresh});}catch(error){if(context.evidence_selection?.synthesized&&['PROVIDER_CONTEXT_LIMIT','PROFILE_INPUT_TOO_LARGE','PROMPT_CONTEXT_LIMIT'].includes(error.code))throw require('../grooming-synthesis.cjs').contextLimit('Provider rejected validated synthesized grooming input for context capacity.',{packetId:context.evidence_packet?.manifest.packetId,storyId:context.story.id,storyRevision:context.story.lockVersion});throw error;}
 let validated={done:true,message:{role:'assistant',content:JSON.stringify(result.output)},response:JSON.stringify(result.output),prompt_configuration:{key,revision:config.revision,fingerprint:config.fingerprint},...(key==='groom.story'?{checkpoint_lock_version:context.story.lockVersion,consolidated_description:context.publication_description||context.description,evidence_packet_id:context.evidence_packet?.manifest.packetId}:{})};
 if(context.final_story_input)validated=await require('../context-pipeline/bridge.cjs').retain(context,validated);
 await fresh();
 if(context.final_story_input)await context.context_pipeline.service.publishable(validated.context_review_version);
 const settled=await pool.query("UPDATE pm_prompts.operations SET state='succeeded',result=$4,error_code=NULL,owner_token=NULL WHERE project_id=$1 AND operation_id=$2 AND key=$3 AND owner_token=$5",[project,operation,key,validated,owner]);
 if(!settled.rowCount)throw Object.assign(Error('Prompt execution ownership changed. No result was published.'),{code:'PROMPT_OWNER_CHANGED',status:409});
 return key==='groom.story'&&!context.final_story_input?require('../grooming-references.cjs').nonblocking(pool,project,validated):validated;
}
async function follow(pool,project,key,operation){
 for(let i=0;i<100;i++){const r=(await pool.query('SELECT * FROM pm_prompts.operations WHERE project_id=$1 AND key=$2 AND operation_id=$3',[project,key,operation])).rows[0];if(!r||!r.successor_id)return r;operation=r.successor_id;}throw Error('Prompt successor chain exceeds its safety limit.');
}
async function execute(options){const owner=randomUUID(),latest=await follow(options.pool,options.project,options.key,options.operation);const operation=latest?.operation_id||options.operation;try{return await executeRequest({...options,operation,owner})}catch(error){await require('../grooming-context-limit.cjs').retain(options.pool,options.project,error);await options.pool.query("UPDATE pm_prompts.operations SET state='blocked',result=NULL,error_code=$4,owner_token=NULL WHERE project_id=$1 AND operation_id=$2 AND key=$3 AND (owner_token=$5 OR owner_token IS NULL AND state IN ('queued','blocked'))",[options.project,operation,options.key,error.code||'PROMPT_EXECUTION_BLOCKED',owner]);throw error;}}
async function restart(pool,project,key,operation,model,actor,options={}){
 const repo=createRepository(pool),configuration=await resolve(pool,project,key,model,options);
 return repo.transaction(async db=>{
  await repo.lock(db,project,operation+':'+key);const old=(await db.query('SELECT * FROM pm_prompts.operations WHERE project_id=$1 AND operation_id=$2 AND key=$3 FOR UPDATE',[project,operation,key])).rows[0];
  if(!old||old.successor_id)throw Object.assign(Error('Reload this operation before restarting.'),{status:409});
  const id=randomUUID(),reuse=hash(old.configuration)===hash(configuration)&&old.state==='succeeded';
  await db.query('INSERT INTO pm_prompts.operations(project_id,operation_id,key,configuration,provenance,predecessor_id,reuse_result,reuse_context_hash) VALUES($1,$2,$3,$4,$5,$6,$7,$8)',[project,id,key,configuration,{},operation,reuse?old.result:null,reuse?old.provenance.contextHash:null]);
  await db.query("UPDATE pm_prompts.operations SET successor_id=$4,owner_token=NULL,state=CASE WHEN state='succeeded' THEN state ELSE 'blocked' END,error_code='PROMPT_RESTARTED' WHERE project_id=$1 AND operation_id=$2 AND key=$3",[project,operation,key,id]);
  await repo.audit(db,project,key,actor,'operation_restarted',{predecessor:operation,successor:id,reuseCandidate:reuse});
  return {operationId:id,predecessorId:operation,state:'queued',message:'Restart prepared under current configuration. The existing workflow can resume this operation.'};
 });
}
module.exports={modelFor,resolve,snapshot,admit,execute,follow,restart};
