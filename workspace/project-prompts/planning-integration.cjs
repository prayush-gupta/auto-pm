'use strict';
const {hash,signature}=require('./catalog.cjs');
const {registry}=require('./contracts.cjs');
const {createLifecycle}=require('./lifecycle.cjs');
const enabled=()=>process.env.AUTO_PM_PROJECT_PROMPTS==='1'&&process.env.AUTO_PM_PROJECT_PROMPT_EXECUTION==='1'&&process.env.AUTO_PM_PROJECT_PROMPT_PLANNING_EXECUTION==='1';
function actor(seed,parent){return seed.promptActor||parent?.snapshot.promptActor||require('../services.cjs').promptContext().actor;}
async function pin(db,project,snapshot,stage,seed,parent){
 if(!enabled())return;
 snapshot.promptActor=actor(seed,parent);
 if(snapshot.promptActor&&process.env.AUTO_PM_IAM_MODE==='enforce'&&!/^[a-f0-9-]{36}$/i.test(snapshot.promptActor))snapshot.promptActor=(await db.query('SELECT identity_id FROM pm_workspace.users WHERE login=$1 AND enabled AND lifecycle=$2',[snapshot.promptActor,'active'])).rows[0]?.identity_id;
 if(!snapshot.promptActor)throw Object.assign(Error('An authorized originating user is required to pin project planning prompts.'),{code:'PROMPT_ACCESS_DENIED',status:403});
 const runtime=require('./runtime.cjs'),settings=require('../runtime.cjs').current();
 const keys=stage==='consolidation'?require('../planning-v2/work-first-contracts.cjs').keys:stage==='epics'?['epics']:['stories'];
 const model=await runtime.modelFor(db,project.id,'plan.'+keys[0],settings);
 snapshot.promptConfigurations={};
 for(const key of keys){
  const config=await runtime.resolve(db,project.id,'plan.'+key,model);
  if(snapshot.scopeContractVersion>=2&&require('../planning-v2/work-first-contracts.cjs').keys.includes(key)&&(config.contractVersion!==2||config.builderVersion!==2))throw Object.assign(Error('Global small-story planning requires qualification of the version 2 '+config.key+' contract. Existing overrides and frozen runs were retained.'),{code:'PROMPT_REVALIDATION_REQUIRED',status:409});
  if(key==='masterStories'&&config.origin==='project')snapshot.promptAdoptionWarnings=[...(snapshot.promptAdoptionWarnings||[]),'Project override for plan.masterStories is retained. Review it for the global small-scope prompt; it was not overwritten.'];
  const operationId='plan-configuration:'+hash({project:project.id,actor:snapshot.promptActor,stage,sourceHash:snapshot.sourceHash,parentRevision:snapshot.parentRevision,epic:snapshot.epic,manifest:snapshot.manifestId,feedback:snapshot.reviewFeedback,config});
  await db.query("INSERT INTO pm_prompts.operations(project_id,operation_id,key,configuration,provenance,state) VALUES($1,$2,$3,$4,$5,'succeeded') ON CONFLICT DO NOTHING",[project.id,operationId,config.key,config,{}]);
  const {instructions,protectedRules,...metadata}=config;
  snapshot.promptConfigurations[key]={...metadata,operationId};
  snapshot.prompts[key]={key,version:config.revision,origin:config.origin,text:''};
 }
 snapshot.model=model.id;snapshot.modelDigest=model.digest??null;if(model.provider==='openai_compatible')snapshot.modelBinding={...model,model:model.id};snapshot.config={...snapshot.config,context:model.contextTokens,output:model.outputTokens,temperature:model.temperature};
 await require('./planning-context.cjs').sources(project,snapshot.promptActor);
}
async function load(db,run){
 const configurations={};
 for(const [key,metadata]of Object.entries(run.snapshot.promptConfigurations||{})){
  if(!metadata.operationId){configurations[key]=metadata;continue;}
  const row=(await db.query('SELECT configuration FROM pm_prompts.operations WHERE project_id=$1 AND operation_id=$2 AND key=$3',[run.project,metadata.operationId,metadata.key])).rows[0];
  if(!row||row.configuration.fingerprint!==metadata.fingerprint)throw Object.assign(Error('The retained planning prompt configuration is unavailable. Exact replay requires a new planning run.'),{status:410,code:'PROMPT_RESTART_REQUIRED'});
  configurations[key]=row.configuration;
 }
 return {...run.snapshot,promptConfigurations:configurations};
}
function context(snapshot,input,key){return {input,...(snapshot.sharedGuidance?{sharedGuidance:snapshot.sharedGuidance}:{}),sources:snapshot.sources.map(s=>({id:s.id,hash:s.revision,revision:s.revision})),...(snapshot.reviewFeedback?{feedback:snapshot.reviewFeedback.reason}:{}),phase:{key,architecture:snapshot.selectedArchitecture||null,...(key==='epics'?{instructions:'Extract the complete global initiative list only; reporting categories follow master story and dependency drafting.'}:{})}};}
function operation(run,key,data){return 'plan:'+run+':'+key+':'+hash(data);}
async function register(db,run,key,data,configuration){
 const id=operation(run.id,key,data);
 await db.query('INSERT INTO pm_prompts.operations(project_id,operation_id,key,configuration,provenance,admitted_context_hash) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING',[run.project,id,'plan.'+key,configuration,{},hash(data)]);
 return id;
}
async function fresh(db,run){
 const engine=require('../planning-v2/engine.cjs'),project=await engine.freshSources(db,run);
 if(!run.snapshot.promptConfigurations)throw Object.assign(Error('This planning run predates project-scoped prompts. Restart planning under a qualified configuration.'),{status:409,code:'PROMPT_RESTART_REQUIRED'});
 if(!(await db.query('SELECT pm_prompts.tester_current_access($1,$2) AS allowed',[run.project,run.snapshot.promptActor])).rows[0]?.allowed)throw Object.assign(Error('The originating planning actor no longer has project access.'),{status:403,code:'PROMPT_ACCESS_DENIED'});
 const current=await require('./planning-context.cjs').sources(project,run.snapshot.promptActor);
 if(hash(current.map(({id,title,text,revision})=>({id,title,text,revision})))!==hash(run.snapshot.sources))throw Object.assign(Error('Planning evidence changed; create a new reviewed run.'),{status:409,code:'PROMPT_EVIDENCE_CHANGED'});
 for(const config of Object.values((await load(db,run)).promptConfigurations)){const entry=registry.snapshot(config);await createLifecycle(db).assertExecutable(db,entry.key,entry);}
 return project;
}
async function broker({pool,run,key,messages,settings,infer,checkScope}){
 const config=(await load(pool,run)).promptConfigurations?.[key];
 if(!config)throw Object.assign(Error('The planning prompt configuration is not pinned. Restart this planning stage.'),{status:409,code:'PROMPT_RESTART_REQUIRED'});
 const data=JSON.parse(messages[1].content).authorized_context;
 const id=operation(run.id,key,data),admitted=(await pool.query('SELECT admitted_context_hash FROM pm_prompts.operations WHERE project_id=$1 AND operation_id=$2 AND key=$3',[run.project,id,'plan.'+key])).rows[0];
 if(!admitted||admitted.admitted_context_hash!==hash(data))throw Object.assign(Error('Planning request was not admitted by the saved executor.'),{status:403,code:'PROMPT_ACCESS_DENIED'});
 return require('./runtime.cjs').execute({pool,project:run.project,key:'plan.'+key,operation:id,settings,
  checkAccess:async()=>{await checkScope();await fresh(pool,await require('../planning-v2/engine.cjs').run(pool,run.id));},
  collect:async()=>{await fresh(pool,await require('../planning-v2/engine.cjs').run(pool,run.id));return data;},infer});
}
module.exports={enabled,pin,load,context,operation,register,fresh,broker};
