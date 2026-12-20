'use strict';

const {probeSearch}=require('./web-research.cjs');
const {send,retry,transient}=require('./setup-transport.cjs');
const {current}=require('./runtime.cjs');
const {managed}=require('./tool-setup-manifest.cjs');
let pool;
const configure=value=>{pool=value;};
const ollama='http://ollama:11434';
const installer='http://installer:8791';
const controlHeaders=()=>({'X-AutoPM-Setup-Key':process.env.INSTALLER_KEY||''});
const unavailable=(message,retryable=false)=>Object.assign(Error(message),{status:503,retryable});

async function request(base,path,options={}){
 const response=await send(base+path,options);
 if(response.ok)return response;
 await response.body?.cancel();
 const temporary=[408,429,502,504].includes(response.status)||
  (base===installer?response.status===409||options.method==='GET'&&response.status===503:response.status===503);
 throw unavailable('The service did not confirm readiness.',temporary);
}

async function listModels(base=ollama,signal){
 const response=await request(base,'/api/tags',{signal});
 const {models}=await response.json();
 if(!Array.isArray(models))throw unavailable('Ollama did not return an installed model list.');
 return models.filter(item=>typeof item.name==='string'&&typeof item.digest==='string')
  .map(({name,digest,size})=>({model:name,digest,downloadBytes:size,toolId:'ollama'}));
}

const modelName=name=>name.includes(':')?name:name+':latest';
async function modelInstalled(model,base=ollama,signal){
 return (await listModels(base,signal)).find(item=>modelName(item.model)===modelName(model));
}

async function verifyModel(model,role,signal){
 if(!await modelInstalled(model,ollama,signal))throw unavailable('The selected model is not installed on the selected Ollama endpoint.');
 const response=await request(ollama,'/api/show',{
  method:'POST',headers:{'Content-Type':'application/json'},signal,body:JSON.stringify({model})
 });
 const {capabilities}=await response.json();
 const capability=role==='embedding'?'embedding':'completion';
 if(!Array.isArray(capabilities)||!capabilities.includes(capability))
  throw unavailable('Ollama could not verify this model for the selected role. Choose a model that supports '+capability+'.');
}

async function pullModel(model,progress,base=ollama,signal){
 const response=await request(base,'/api/pull',{
  method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({model,stream:true}),signal
 });
 let fragment='',lastUpdate=0,complete=false;
 const decoder=new TextDecoder();
 for await(const chunk of response.body){
  fragment+=decoder.decode(chunk,{stream:true});
  if(fragment.length>1024*1024)throw unavailable('Ollama sent an invalid download status.');
  let end;
  while((end=fragment.indexOf('\n'))!==-1){
   const line=fragment.slice(0,end);
   fragment=fragment.slice(end+1);
   if(!line.trim())continue;
   const result=JSON.parse(line);
   if(result.error)throw unavailable('Ollama rejected the model download. Check the selected model and available storage, then retry.',/unexpected EOF|connection reset|timed? ?out|temporary failure|TLS handshake|network is unreachable|no such host|deadline exceeded/i.test(result.error));
   if(result.status==='success')complete=true;
   if(Number.isFinite(result.completed)&&result.total>0&&Date.now()-lastUpdate>=1000){
    lastUpdate=Date.now();
    await progress(Math.min(99,Math.floor(result.completed/result.total*100)));
   }
  }
 }
 if(!complete||!await modelInstalled(model,base,signal))throw unavailable('Ollama did not confirm the model installation. Retry to reconcile it.',true);
}

const manual={
 n8n:'Finish n8n owner signup and verify an API key with workflow read permission. Project workflow bindings remain separate.',
 openproject:'Complete OpenProject setup and verify an API connection in Settings.',
 outline:'Sign in through Local Auto-PM identity, create the Outline team, and verify its API key here.',
 runner:'Configure the governed executor and approved repository bindings before using the Runner.'
};
async function control(service,method,credentials=false,signal){
 if(!managed.has(service))throw unavailable('This service has no managed installer action.');
 const response=await request(installer,'/services/'+service+(credentials?'/bootstrap-credentials':''),{
  method,headers:controlHeaders(),signal
 });
 return response.json();
}
async function controlHealth(){
 try{
  const response=await request(installer,'/health',{headers:controlHeaders()});
  const data=await response.json();
  if(data.ready===true)return {status:'ready'};
 }catch{}
 return {status:'unavailable',message:'The restricted Docker installer is unavailable.'};
}

async function probe(step,signal){
 const {toolId,mode,model}=step;
 if(mode==='connect')throw unavailable('An authorized Integration Manager connection for this tool is unavailable. Review the connection in Settings.');
 if(model)return verifyModel(model,step.role,signal);
 if(toolId==='ollama'){await listModels(ollama,signal);return;}
 if(toolId==='indexer'){
  const readiness=await request('http://indexer:8790','/scoped/readiness',{signal,headers:{'X-AutoPM-Key':process.env.AUTO_PM_RAG_KEY||''}})
   .then(response=>response.json());
  if(!readiness?.ready)throw unavailable('The scoped Auto-RAG indexer could not verify its engine and storage.',true);
  try{await verifyModel(current().embedModel,'embedding',signal);}
  catch(error){if(transient(error))throw error;throw unavailable('Install and verify an embedding model in Settings before using the indexer.');}
  return;
 }
 if(toolId==='ddgs'||toolId==='degoog'){
  const results=await probeSearch({...current(),degoogUrl:'http://degoog:4444',ddgsUrl:'http://ddgs:4479'},{signal,send,only:toolId});
  const result=results.find(item=>item.name===toolId);
  if(!result?.ok)throw unavailable('The setup search provider did not pass discovery.',[0,408,429,502,503,504].includes(result?.status));
  return;
 }
 if(toolId==='outline-db'||toolId==='outline-cache'){
  const status=await control(toolId,'GET',false,signal);
  if(status.health!=='healthy')throw unavailable('Outline dependency is not ready.',!['dead','exited'].includes(status.health));
  return;
 }
 if(['n8n','openproject','outline'].includes(toolId))return require('./tool-setup-commissioning.cjs').probe(pool,toolId,signal);
 if(toolId==='runner'){
  const status=await control(toolId,'GET',false,signal);
  if(status.health!=='healthy')throw unavailable('Runner installation dependencies are not ready. Project execution remains separately governed.',!['dead','exited'].includes(status.health));
  return;
 }
 throw unavailable('Readiness is unavailable for this tool.');
}

async function execute(step,progress,signal){
 if(step.mode==='connect')return probe(step,signal);
 if(step.model)return retry(async()=>{
  if(step.download&&!await modelInstalled(step.model,ollama,signal))await pullModel(step.model,progress,ollama,signal);
  return probe(step,signal);
 },signal);
 try{await probe(step,signal);return;}catch{signal?.throwIfAborted();}
 try{await retry(()=>control(step.toolId,'POST',false,signal),signal);}catch{
  signal?.throwIfAborted();
  const ports={n8n:'18783',openproject:'18781',outline:'18782 and 18784',degoog:'18785'};
  const port=ports[step.toolId];
  throw unavailable('The installer could not start this service. Check Docker'+(port?' and local port availability ('+port+')':'')+' and retry.');
 }
 const id=step.toolId;
 if(manual[id]&&id!=='runner'){
  await retry(async()=>{
   if(id==='openproject')return require('./tool-setup-commissioning.cjs').ready(signal);
   const endpoint=id==='n8n'?'http://n8n:5678':'http://outline:3000';
   const response=await request(endpoint,id==='n8n'?'/healthz/readiness':'/_health',{signal});
   if(id==='n8n'){
    if((await response.json()).status!=='ok')throw unavailable('n8n is still starting.',true);
   }else await response.body?.cancel();
  },signal);
  try{return await probe(step,signal);}catch{throw unavailable(manual[id]);}
 }
 return retry(()=>probe(step,signal),signal);
}

module.exports={execute,probe,listModels,modelInstalled,pullModel,control,controlHealth,configure};
