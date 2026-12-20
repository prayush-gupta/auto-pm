'use strict';
const crypto=require('node:crypto');
const paths=require('./runner-paths.cjs');
const budgets=require('../profile-capacity.cjs');
const {hash,definition}=require('./catalog.cjs');
const enabled=()=>process.env.AUTO_PM_PROJECT_PROMPTS==='1'&&process.env.AUTO_PM_PROJECT_PROMPT_EXECUTION==='1'&&process.env.AUTO_PM_PROJECT_PROMPT_RUNNER_EXECUTION==='1';
const keys={develop:'runner.develop',remediate:'runner.remediate',qa_stage_one:'runner.qaStageOne'};
const operation=key=>key==='runner.qaStageOne'?'qa.execute':'development.execute';
const frozenFields=['job_type','execution_mode','sandbox_profile','work_package','repository','inputs','policy','model','key_id','model_binding'];
function schema(key,architecture,profile){const result= {type:'object',required:['files'],additionalProperties:false,properties:{files:{type:'object',minProperties:1,maxProperties:32,propertyNames:{type:'string',maxLength:200,pattern:paths.pattern(key,profile)},additionalProperties:{type:'string',maxLength:1048576}}}};
 const approved=paths.markdown(architecture);if(key!=='runner.qaStageOne'&&approved.length)result.properties.files.propertyNames={anyOf:[result.properties.files.propertyNames,{enum:approved}]};return result;
}
function runnerTask(key,profile='python-v1'){
 const detail=key==='runner.qaStageOne'?paths.stack(profile).test:'Use the selected profile and only the supported source paths in the file schema.';
 return definition(key).defaultInstructions+' Execution profile: '+profile+'. '+detail;
}
function frozenRequest(binding,body){
 if(typeof body.frozenRequest!=='string'||Buffer.byteLength(body.frozenRequest)>262144||crypto.createHash('sha256').update(body.frozenRequest).digest('hex')!==binding.requestHash)throw Error('Runner frozen request mismatch');
 return JSON.parse(body.frozenRequest);
}
async function architectureFor(pool,project,request){
 return require('../bootstrap/readiness.cjs').admission(pool,project,Number(request.work_package.id),{development:request.job_type!=='qa_stage_one',base:request.repository.base_sha});
}
function validateRequest(binding,body,architecture){
 const request=frozenRequest(binding,body),context=body.context,key=keys[request.job_type];
 if(!key||Object.keys(request).some(k=>!frozenFields.includes(k))||operation(key)!==body.operation||!/^job_[a-f0-9]{32}$/.test(body.jobId))throw Error('Invalid Runner prompt operation');
 if(!context||context.job_id!==body.jobId||context.job_type!==request.job_type||hash(context.story)!==hash(request.work_package))throw Error('Runner context differs from frozen story');
 if(String(request.work_package?.project_id)!==String(binding.projectId)||String(request.work_package?.id)!==String(binding.workPackageId)||!binding.repositoryIds.includes(request.repository?.repository_id))throw Error('Runner scope mismatch');
 paths.stack(context.execution_profile);
 if(!context.source||typeof context.source!=='object'||Array.isArray(context.source)||Object.keys(context.source).length>12)throw Error('Runner source budget exceeded');
 for(const [path,text]of Object.entries(context.source))if(!paths.allowed(path,{source:true,profile:context.execution_profile,markdown:paths.markdown(architecture)})||typeof text!=='string'||Buffer.byteLength(text)>65536)throw Error('Runner source path denied');
 if(Buffer.byteLength(JSON.stringify(context))>900000)throw Error('Runner context budget exceeded');
 return {request,context,key};
}
function fitSources(authorized,config,key){
 const {context,architecture}=authorized.payload;
 const required=Object.fromEntries(Object.entries(context.source).filter(([name])=>paths.markdown(architecture).includes(name)));
 const optional=Object.entries(context.source).filter(([name])=>!Object.hasOwn(required,name)).sort(([a],[b])=>a.localeCompare(b,'en'));
 const withSources=files=>({...authorized,payload:{...authorized.payload,context:{...context,source:{...required,...Object.fromEntries(files)}}}});
 const entry=require('./contracts.cjs').registry.snapshot(config),impl=require('./assemble.cjs').implementation(entry);
 const render=(_required,files)=>{
  const candidate=withSources(files);
  const request=impl.assemble({key,entry,instructions:config.instructions,context:candidate,model:config.model});
  return {messages:request.messages,format:candidate.responseContract};
 };
 return withSources(budgets.optional(config.model.capacity,required,optional,render));
}
function create({pool,settings=()=>require('../runtime.cjs').current()}){
 const runtime=require('./runtime.cjs');
 function check({result,key}){if(!enabled()||!pool||!Object.values(keys).includes(key)||result.claims.actions?.includes(operation(key))!==true)throw Error('Qualified scoped Runner prompt path required');}
 async function pin(args){
  const {result,binding,key,reauthorize}=args;check(args);await reauthorize();
  const root='runner-configuration:'+hash({execution:result.claims.executionId,resource:result.resource.id,request:binding.requestHash,key});
  const latest=await runtime.follow(pool,result.claims.projectId,key,root);
  const id=latest?.operation_id||root;
  const config=await runtime.admit(pool,result.claims.projectId,id,key,settings());
  if(config.model.provider==='openai_compatible'){
   if(binding.modelBinding?.provider!=='openai_compatible')throw Error('Runner project-key binding is required');
   require('../model-bindings.cjs').assertSame({...config.model,model:config.model.id},binding.modelBinding);
  }else if(!binding.modelBinding||binding.modelBinding.remote!==false||binding.modelBinding.modelDigest!==config.model.digest||! [config.model.id,config.model.id.replace(/:latest$/,'')].includes(binding.modelBinding.model))throw Error('Runner qualified model differs from saved project assignment');
  if(Number.isSafeInteger(result.execution?.expiresAt))await pool.query("UPDATE pm_prompts.operations SET provenance=provenance||$4::jsonb WHERE project_id=$1 AND operation_id=$2 AND key=$3",[result.claims.projectId,id,key,{runnerExecutionId:result.claims.executionId,runnerExpiresAt:result.execution.expiresAt}]);
  await reauthorize();return {operationId:id,key,fingerprint:config.fingerprint,model:config.model};
 }
 async function execute(args){
  const {result,binding,body,reauthorize}=args;
  await reauthorize();const frozen=frozenRequest(binding,body);
  if(String(frozen.work_package?.project_id)!==String(binding.projectId)||String(frozen.work_package?.id)!==String(binding.workPackageId)||!binding.repositoryIds.includes(frozen.repository?.repository_id))throw Error('Runner scope mismatch');
  const initial=(await pool.query('SELECT id,name,state,version,content FROM pm_workspace.features WHERE id=$1',[result.claims.projectId])).rows[0];if(!initial)throw Error('Runner project unavailable');
  const architecture=await architectureFor(pool,initial,frozen);
  const {request,context,key}=validateRequest(binding,body,architecture);
  const pinned=await pin({...args,key}),projectId=result.claims.projectId,actor=result.claims.userId;
  const id='runner:'+hash({execution:result.claims.executionId,resource:result.resource.id,job:body.jobId,key,context});
  await pool.query('INSERT INTO pm_prompts.operations(project_id,operation_id,key,configuration,provenance) SELECT project_id,$1,key,configuration,\'{}\'::jsonb FROM pm_prompts.operations WHERE project_id=$2 AND operation_id=$3 AND key=$4 ON CONFLICT DO NOTHING',[id,projectId,pinned.operationId,key]);
  const collect=async config=>{
   const project=(await pool.query('SELECT id,name,state,version,content FROM pm_workspace.features WHERE id=$1',[projectId])).rows[0];if(!project)throw Error('Runner project unavailable');
   const currentArchitecture=await architectureFor(pool,project,request);
   if(hash(currentArchitecture)!==hash(architecture))throw Error('Approved Runner architecture changed');
   const native=await require('./native-preview.cjs').collectPreview({project,actor,key,workPackageId:Number(binding.workPackageId)});
   const frozen=request.work_package.acceptance_criteria||[];
   if(!native.criteria.length||hash(frozen)!==hash(native.criteria))throw Error('Approved Runner acceptance criteria changed');
   if(request.work_package.description!==require('../grooming-tasks.cjs').baseDescription(native.story.description.raw)||hash(request.work_package.implementation_tasks||[])!==hash(native.executionTasks.tasks)|| (request.work_package.task_plan_hash||null)!==native.executionTasks.plan_hash)throw Error('Approved Runner story or technical tasks changed');
   const authorized={project:{id:project.id,name:project.name,version:project.version},messages:[{role:'user',content:runnerTask(key,context.execution_profile)}],payload:{request,context,architecture,native:{storyId:native.story.id,revision:native.story.lockVersion,criteria:native.criteria}},references:native.sources.map(s=>({id:s.id,url:s.url,hash:s.hash,revision:s.revision})),responseContract:schema(key,architecture,context.execution_profile),task:runnerTask(key,context.execution_profile)};
   // Approved documentation paths and all authorized story/architecture inputs
   // are required. Optional source files are selected whole, in stable order.
   if(!config?.model?.capacity)return authorized;
   return fitSources(authorized,config,key);
  };
  const services=require('../services.cjs');if(!services.hasRetainedModelBroker())throw Error('Retained Runner broker required');
  const response=await runtime.execute({pool,project:projectId,key,operation:id,settings:settings(),collect,checkAccess:reauthorize,infer:r=>services.retainedInference({pool,projectId,actor,trigger:['project-prompt-runner',body.jobId,id,r.attempt,hash(r.messages)],role:definition(key).role,beforeDispatch:reauthorize,body:{model:r.model.id,...(r.model.provider==='openai_compatible'?{_modelBinding:{...r.model,model:r.model.id}}:{}),stream:false,think:false,format:r.schema,messages:r.messages,options:{num_ctx:r.model.contextTokens,num_predict:r.model.outputTokens,temperature:r.model.temperature}}})});
  const output=JSON.parse(response.message.content);paths.validateFiles(key,output.files,paths.markdown(architecture),context.execution_profile);return output;
 }
 return {pin,execute};
}
async function preview(pool,projectId,actor,key){
 const fs=require('node:fs'),file=process.env.AUTO_PM_RUNNER_PROMPT_PREVIEWS_FILE;
 if(!file)throw Object.assign(Error('Configure the tester’s own scoped Runner execution preview binding before qualification.'),{status:403});
 const rows=JSON.parse(fs.readFileSync(file,'utf8'));
 const matches=Array.isArray(rows)?rows.filter(r=>r.projectId===projectId&&r.actor===actor&&r.key===key&&r.enabled===true):[];
 if(matches.length!==1)throw Object.assign(Error('One current tester-owned Runner preview binding is required.'),{status:403});
 const b=matches[0],origin=new URL(b.origin);
 if(origin.protocol!=='https:'||origin.username||origin.password||origin.pathname!=='/'||origin.search||origin.hash||!process.env[b.tokenEnv])throw Error('Qualified HTTPS Runner preview binding required');
 for(const id of [b.executionId,b.resourceId])if(!/^[a-f0-9-]{36}$/i.test(id))throw Error('Invalid Runner preview identity');
 if(!/^job_[a-f0-9]{32}$/.test(b.jobId))throw Error('Invalid Runner preview job');
 const response=await require('../http-client.cjs').fetch(new URL('/v1/executions/'+b.executionId+'/resources/'+b.resourceId+'/jobs/'+b.jobId+'/prompt-context',origin),{headers:{Authorization:'Bearer '+process.env[b.tokenEnv]},redirect:'error',signal:require("./../timeout-policy.cjs").signal("workspace.project-prompts.runner.request.1",30000)});
 if(!response.ok)throw Error('Tester-owned Runner preview is unavailable');
 const raw=await response.text();if(Buffer.byteLength(raw)>1048576)throw Error('Runner preview exceeds budget');
 const value=JSON.parse(raw),request=JSON.parse(value.frozenRequest);
 if(value.actor!==actor||keys[request.job_type]!==key)throw Error('Runner preview belongs to another identity or prompt');
 const project=(await pool.query('SELECT id,name,state,version,content FROM pm_workspace.features WHERE id=$1',[projectId])).rows[0];
 const trackerId=String(project?.content.openProject?.id||project?.content.settings?.openProjectId);
 const architecture=await architectureFor(pool,project,request);
 validateRequest({requestHash:crypto.createHash('sha256').update(value.frozenRequest).digest('hex'),projectId:trackerId,workPackageId:request.work_package.id,repositoryIds:[request.repository.repository_id]}, {frozenRequest:value.frozenRequest,context:value.context,jobId:b.jobId,operation:operation(key)},architecture);
 const native=await require('./native-preview.cjs').collectPreview({project,actor,key,workPackageId:Number(request.work_package.id)});
 if(!native.criteria.length||hash(request.work_package.acceptance_criteria||[])!==hash(native.criteria))throw Error('Runner preview acceptance criteria changed');
 if(request.work_package.description!==require('../grooming-tasks.cjs').baseDescription(native.story.description.raw)||hash(request.work_package.implementation_tasks||[])!==hash(native.executionTasks.tasks)||(request.work_package.task_plan_hash||null)!==native.executionTasks.plan_hash)throw Error('Runner preview story or technical tasks changed');
 return {project:{id:project.id,name:project.name,version:project.version},messages:[{role:'user',content:runnerTask(key,value.context.execution_profile)}],payload:{request,context:value.context,architecture},references:native.sources.map(s=>({id:s.id,url:s.url,hash:s.hash,revision:s.revision})),responseContract:schema(key,architecture,value.context.execution_profile),task:runnerTask(key,value.context.execution_profile)};
}
module.exports={enabled,keys,schema,validateRequest,fitSources,create,preview};
