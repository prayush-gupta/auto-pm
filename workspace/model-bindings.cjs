'use strict';
const {hash}=require('./planning-modes.cjs');
const failure=(code,message)=>Object.assign(Error(message),{code,noRetry:true});
function assignment(value){return typeof value==='string'?{model:value,key_id:null}:value&&typeof value==='object'?{model:value.model,key_id:value.key_id??null}:null;}
function selected(settings,role,fallback,runtime=require('./runtime.cjs').current()){
 return assignment(settings?.agentModels?.[role])||(role==='regroom'?assignment(settings?.agentModels?.groom):null)||
  (settings?.modelDefaults?.chat?{model:settings.modelDefaults.chat,key_id:settings.modelDefaults.chatKeyId??null}:
   {model:fallback||runtime.chatModel,key_id:(!fallback||fallback===runtime.chatModel)?runtime.chatKeyId??null:null});
}
function identity(binding){return binding.provider==='openai_compatible'?{provider:binding.provider,model:binding.model,key_id:binding.key_id,base_url:binding.base_url,configuration_revision:String(binding.configuration_revision)}:{provider:'ollama',model:binding.model};}
function assertSame(expected,current){if(hash(identity(expected))!==hash(identity(current)))throw failure('MODEL_BINDING_CHANGED','Model or endpoint configuration changed. Restart with the current reviewed configuration.');}
async function resolve(db,settings,project,role,{model,frozen,testAssignment,allowDeleted=false}={}){
 const p=project?(await db.query('SELECT content FROM pm_workspace.features WHERE id=$1',[project])).rows[0]:null;
 if(project&&!p)throw failure('scope_denied','Project inference authority is unavailable.');
 const choice=testAssignment||selected(p?.content?.settings,role,model||settings.chatModel,settings);
 if(!choice?.model)throw failure('MODEL_MISSING','Enter a model name.');
 let binding;
 if(choice.key_id!==null&&choice.key_id!==undefined){
  if(!project)throw failure('scope_denied','Project scope is required for a closed model.');
  const key=(await db.query(`SELECT id,base_url,configuration_revision FROM pm_workspace.project_api_keys WHERE managed_tool IS NULL AND (project=$1 OR (project IS NULL AND (parent_project_id IS NULL OR parent_project_id=(SELECT parent_project_id FROM pm_workspace.features WHERE id=$1)))) AND id=$2 ${allowDeleted?'':'AND deleted_at IS NULL AND sealed IS NOT NULL'}`,[project,choice.key_id])).rows[0];
  if(!key)throw failure('KEY_MISSING','Key missing. Select a configured project key before running this agent.');
  binding={provider:'openai_compatible',model:choice.model,key_id:key.id,base_url:key.base_url,configuration_revision:String(key.configuration_revision)};
 }else binding={provider:'ollama',model:model||choice.model,key_id:null};
 if(frozen)assertSame(frozen,binding);
 Object.defineProperty(binding,'summarizeContext',{value:p?.content?.settings?.summarizeContext!==false});
 return binding;
}
module.exports={assignment,selected,identity,assertSame,resolve,failure};
