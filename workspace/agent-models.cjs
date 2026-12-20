const {fetch}=require('./http-client.cjs');
const roles={
  intake:'Intake product manager',
  research:'Research planner and page author',
  architecture:'Architecture and Foundation designer',
  webResearch:'Web research analyst',
  writer:'Documentation writer',
  reviewer:'Documentation reviewer',
  criteria:'Acceptance criteria writer',
  backlog:'Backlog planner',
  assistant:'Project Q&A assistant',
  groom:'Story grooming agent',
  regroom:'Story re-grooming agent',
  develop:'Development agent',
  remediate:'Remediation agent',
  qa_stage_one:'Stage-one QA test author',
};
const runnerRoles=['groom','develop','remediate','qa_stage_one'];

function normalizeAssignments(raw){
  if(!raw||typeof raw!=='object'||Array.isArray(raw))throw Error('Invalid agent model assignments.');
  const result={};
  for(const [role,input] of Object.entries(raw)){
    if(!Object.hasOwn(roles,role))throw Error('Unknown agent.');
    const legacy=typeof input==='string',value=legacy?{model:input,key_id:null}:input;
    if(!value||typeof value!=='object'||Array.isArray(value)||typeof value.model!=='string'||Object.keys(value).some(k=>!['model','key_id'].includes(k)))throw Error('Invalid agent model assignment.');
    const model=value.model,key_id=value.key_id??null;
    if(!model){if(key_id)throw Error('Enter a model name for the selected key.');continue;}
    if(model.length>512||/[\x00-\x1f\x7f]/.test(model)||!model.trim())throw Error('Enter a model name without control characters.');
    if(key_id!==null&&(typeof key_id!=='string'||! /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(key_id)))throw Error('Choose a project key.');
    result[role]=legacy?model:{model,key_id};
  }
  return result;
}
async function validateAssignmentKeys(db,project,assignments,prior={}){
 for(const [role,value] of Object.entries(assignments)){
  const key=value?.key_id;if(!key)continue;
  const exists=(await db.query('SELECT id FROM pm_workspace.project_api_keys WHERE managed_tool IS NULL AND (project=$1 OR (project IS NULL AND (parent_project_id IS NULL OR parent_project_id=(SELECT parent_project_id FROM pm_workspace.features WHERE id=$1)))) AND id=$2',[project,key])).rows[0];
  if(!exists&&prior[role]?.key_id!==key)throw Error('Choose a key belonging to this project.');
 }
}
async function defaultChatAssignment(db,project,prior={},model=prior.chat||'',key_id=prior.chatKeyId??null){
 const choice=normalizeAssignments({assistant:{model,key_id}}).assistant;
 await validateAssignmentKeys(db,project,choice?{assistant:choice}:{},{assistant:{key_id:prior.chatKeyId}});
 return {...prior,chat:choice?.model||undefined,chatKeyId:choice?.key_id??null};
}
async function modelCatalog(provider,settings){
  if(provider==='openrouter')return {models:[],notice:'This deployment uses local Ollama models.'};
  if(provider!=='ollama')throw Error('Unknown model provider.');
  try{
    const url=settings.ollamaUrl+'/api/tags';
    const response=await fetch(url,{redirect:'error'});
    if(!response.ok)throw Error('Unavailable');
    const data=await response.json();
    const names=data.models.filter(m=>!m.remote_model&&!m.remote_host&&m.name!==settings.embedModel).map(m=>m.name);
    const models=[...new Set(names.filter(name=>{
      try{return typeof name==='string'&&!/(?:-cloud|:cloud)$/i.test(name)&&Boolean(normalizeAssignments({writer:name}).writer)}catch{return false}
    }))].sort();
    const results=await Promise.allSettled(models.map(async model=>{
      const info=await fetch(settings.ollamaUrl+'/api/show',{method:'POST',redirect:'error',
        headers:{'Content-Type':'application/json'},body:JSON.stringify({model})});
      if(!info.ok)throw Error('Model details unavailable');
      const details=await info.json();
      if(!details.capabilities?.includes('completion'))return null;
      try{return await require('./profile-capacity.cjs').resolve({model},settings,{fetcher:async()=>({ok:true,json:async()=>details})});}
      catch(error){return {model,code:error.code||'MODEL_CAPACITY_UNKNOWN'};}
    }));
    const available=models.filter((_,index)=>results[index].status==='fulfilled'&&results[index].value);
    const skipped=results.some(result=>result.status==='rejected');
    const capacities=Object.fromEntries(results.filter(r=>r.status==='fulfilled'&&r.value).map(r=>[r.value.model,r.value]));
    const labels=Object.create(null),library=require('./local-library.cjs');
    const runtime=settings.inferenceRuntime||'ollama';
    const installed=runtime!=='llama.cpp'||await require('./llama-runtime.cjs').installed();
    const revisions=new Map(data.models.map(m=>[m.name,m.digest]));
    const verifiedLocal=new Set(),seen=new Map(),aliases=Object.create(null);
    for(const item of settings.localArtifacts||[]){
      if(!available.includes(item.name))available.push(item.name);
    }
    for(const name of available){
      const pin=library.binding(settings,name);
      let state='Ollama';
      if(pin.id&&pin.revision!==revisions.get(name))state='Unavailable — restore the registered revision or repeat reuse.';
      if(runtime==='ollama'&&(!pin.id||pin.revision===revisions.get(name))&&models.includes(name))verifiedLocal.add(name);
      if(runtime==='llama.cpp'){
        try{
          await library.verify(pin,fetch,undefined,undefined,data.models);
          if(!installed)throw library.unavailable('Install llama.cpp and set AUTO_PM_LLAMA_SERVER on the broker host.');
          verifiedLocal.add(name);
          state='llama.cpp · verified GGUF';}
        catch(e){state='Unavailable — '+e.message;}
      }
      labels[name]=[name,pin.quant,pin.id?.slice(0,12),pin.revision?.slice(0,10),state].filter(Boolean).join(' · ');
    }
    const unique=available.filter(name=>{
      const pin=library.binding(settings,name);
      if(!pin.id||pin.revision!==revisions.get(name))return true;
      const key=pin.id+':'+pin.revision;
      if(seen.has(key)){aliases[name]=seen.get(key);return false;}
      seen.set(key,name);return true;
    });
    const hardware=require('./tool-setup-hardware.cjs');
    const recommendations=hardware.recommend(hardware.measure(null,settings.ollamaUrl),names).map(item=>({
      ...item,usable:item.installed&&available.includes(item.model)&&
        verifiedLocal.has(item.model)
    }));
    return {models:unique,labels,aliases,capacities,recommendations,notice:skipped?'Some Ollama model details were unavailable. Refresh the model list to retry.':available.length?'':'No local chat models found in Ollama.'};
  }catch{
    return {models:[],notice:'Ollama model list is unavailable. Refresh the model list to retry.'};
  }
}
async function requireInstalledModel(model,settings,expectedDigest,fetcher=fetch,signal){
  let tags;
  try{
    const response=await fetcher(settings.ollamaUrl+'/api/tags',{redirect:'error',signal});
    if(!response.ok)throw Error('Ollama model inventory failed');
    tags=(await response.json()).models;
  }catch(error){
    throw Object.assign(Error('Local Ollama model inventory is unavailable',{cause:error}),{code:'MODEL_UNAVAILABLE'});
  }
  const name=model.split('/').at(-1).includes(':')?model:model+':latest';
  if(!Array.isArray(tags)||!tags.some(entry=>entry&&(entry.name===name||entry.name===model)&&
      !entry.remote_model&&!entry.remote_host))
    throw Object.assign(Error('Requested model is not installed locally in Ollama'),{code:'MODEL_NOT_INSTALLED'});
  const installed=tags.find(entry=>entry&&(entry.name===name||entry.name===model)&&!entry.remote_model&&!entry.remote_host);
  if(expectedDigest&&installed.digest!==expectedDigest)throw Object.assign(Error('Saved planning model digest changed; restore the pinned model or create a new reviewed run.'),{code:'PLANNING_MODEL_CHANGED'});
  return installed.digest;
}
module.exports={roles,runnerRoles,normalizeAssignments,validateAssignmentKeys,defaultChatAssignment,modelCatalog,requireInstalledModel};
