'use strict';
const {createService}=require('./service.cjs');
const {definition,hash}=require('./catalog.cjs');
function createHandler({pool,infer,runtime}){
 const executionEnabled=key=>process.env.AUTO_PM_PROJECT_PROMPT_EXECUTION==='1'&&(key.startsWith('runner.')?require('./runner.cjs').enabled():key.startsWith('plan.')?require('./planning-integration.cjs').enabled():key==='assistant.answer'?require('./assistant.cjs').enabled():definition(key).adapter==='application'?require('./application.cjs').enabled():true);
 async function project(id){const p=(await pool.query('SELECT id,name,content,parent_project_id FROM pm_workspace.features WHERE id=$1',[id])).rows[0];if(!p)throw Object.assign(Error('Project unavailable.'),{status:403});return p;}
 async function authorize(id,actor,action){
  const scope=require('../iam/context.cjs').storage.getStore();
  if(process.env.AUTO_PM_IAM_MODE==='enforce'){
   if(!scope?.context||scope.context.actorId!==actor||scope.request?.scope?.projectId!==id)return false;
   // Re-enter scoped SQL on every check to refresh current session/permissions.
   await project(id);
   return require('../iam/policy.cjs').evaluate(await require('../iam/transaction.cjs').snapshot(pool,scope.context.actorId,scope.context.sessionId),
    {...scope.request,operation:action==='edit'?'project.configure':'content.view'}).allowed;
  }
  const user=(await pool.query('SELECT login,role FROM pm_workspace.users WHERE login=$1 AND enabled',[actor])).rows[0];
  await project(id);return !!user&&(action!=='edit'||user.role==='admin');
 }
 async function modelFor(id,key){
  return require('./runtime.cjs').modelFor(pool,id,key,runtime());
 }
 async function projectPreview(id,actor,key,workPackageId){
  if(!await authorize(id,actor,'read'))throw Object.assign(Error('Project preview access was revoked.'),{status:403});
  if(definition(key).adapter==='application')return require('./application.cjs').preview(pool,id,actor,key);
  if(key==='assistant.answer')return require('./assistant.cjs').context(pool,id,actor,{preview:true});
  return require('./native-preview.cjs').featurePreview(pool,{project:await project(id),actor,key,workPackageId});
 }
 const service=createService({pool,authorize,modelFor,projectPreview,infer,attestationEvidence:async(id,t)=>require('./attestation.cjs').evidence(pool,t)});
 return async function handle({req,res,url,projectId,key,action,body,identity,json}){
  if(process.env.AUTO_PM_PROJECT_PROMPTS!=='1')return json(res,503,{error:'Project prompt editing is not enabled. Install and qualify the prompt migration first.',code:'PROMPTS_NOT_ENABLED'});
  const actor=identity.userId||identity.login;
  try{
   if(req.method==='GET'&&!key){
    const scope=url.searchParams.get('scope')==='system'?'system':'project';
    const data=await service.list(projectId,actor,url.searchParams.get('role'),scope);
    return json(res,200,{...data,systemAdmin:identity.admin,executionEnabled:data.prompts.some(p=>executionEnabled(p.key)),prompts:data.prompts.map(p=>({...p,executionEnabled:executionEnabled(p.key),canActivate:p.canActivate&&executionEnabled(p.key),...(scope==='system'?{version:p.systemVersion,canEdit:identity.admin,canActivate:identity.admin,draftRevision:p.candidateRevision||null}:{} )}))});
   }
   if(req.method==='GET'&&key&&action==='history')return json(res,200,{revisions:await service.history(projectId,key,actor)});
   if(req.method==='GET'&&key&&action==='operations'){
    if(!await authorize(projectId,actor,'read'))return json(res,403,{error:'Project access required.'});
    return json(res,200,{operations:(await pool.query("SELECT operation_id,state,error_code,predecessor_id,successor_id,created_at,configuration->>'revision' AS revision FROM pm_prompts.operations WHERE project_id=$1 AND key=$2 ORDER BY created_at DESC LIMIT 30",[projectId,key])).rows});
   }
   if(req.method!=='POST')return json(res,405,{error:'Unsupported prompt action.'});
   if(action==='self-approval')return json(res,200,await service.setSelfApproval(projectId,actor,body.enabled));
   if(action==='tester')return json(res,200,await service.assignTester(projectId,body.actor,actor,body.remove===true));
   if(action==='save')return json(res,200,await service.save(projectId,key,body.instructions,actor,body.expectedVersion));
   if(action==='test')return json(res,200,await service.test(projectId,key,body.revision,actor,body.scope==='system'?'system':'project',body.workPackageId));
   if(action==='activate'){
    if(key.startsWith('runner.')&&!require('./runner.cjs').enabled())return json(res,409,{error:'Qualify Runner prompt baselines and enable scoped Runner prompt execution before activating overrides.'});
    if(!key.startsWith('runner.')&&definition(key).adapter==='application'&&!require('./application.cjs').enabled())return json(res,409,{error:'Qualify application prompt baselines and enable the application execution path before activating overrides.'});
    if(key==='assistant.answer'&&!require('./assistant.cjs').enabled())return json(res,409,{error:'Qualify the assistant baseline and enable its execution path before activating overrides.'});
    if(key.startsWith('plan.')&&!require('./planning-integration.cjs').enabled())return json(res,409,{error:'Qualify planning baselines and enable the planning execution path before activating planning overrides.'});
    if(process.env.AUTO_PM_PROJECT_PROMPT_EXECUTION!=='1')return json(res,409,{error:'Editor-only rollout: qualify the system baseline and enable the Grooming execution path before activating project overrides.'});
    return json(res,200,await service.activate(projectId,key,body.revision,actor,body.expectedVersion));
   }
   if(action==='reset')return json(res,200,await service.reset(projectId,key,actor,body.expectedVersion));
   if(action==='preview')return json(res,200,await service.preview(projectId,key,body.revision,actor,body.scope==='system'?'system':'project',body.workPackageId));
   if(action==='inherit')return json(res,200,await service.inherit(projectId,key,body.systemRevision,actor,body.expectedVersion));
   if(action==='move')return json(res,200,await service.move(projectId,key,actor,body.expectedVersion));
   if(action==='restart'){
    if(!await authorize(projectId,actor,'edit'))return json(res,403,{error:'Project prompt administration required.'});
    if(key.startsWith('plan.')&&String(body.operationId).startsWith('plan-configuration:'))return json(res,409,{error:'This is a frozen planning configuration reference. Create a new planning stage to change it.'});
    const successor=await require('./runtime.cjs').restart(pool,projectId,key,body.operationId,await modelFor(projectId,key),actor);
    if(key.startsWith('runner.')&&String(body.operationId).startsWith('runner-configuration:'))successor.message='Runner configuration successor prepared. Submit a new scoped Runner job with a new idempotency key to receive its metadata; existing jobs remain frozen and cannot resume under the new configuration.';
    return json(res,200,successor);
   }
   return json(res,404,{error:'Unknown prompt action.'});
  }catch(error){return json(res,error.status||400,{error:error.code==='PROMPT_OUTPUT_INVALID'?'The prompt did not pass its output contract. Nothing was published.':error.message,code:error.code});}
 };
}
module.exports={createHandler};
