'use strict';

function create({modelInstalled,pullModel}){
 let job=null;
 function start(value,endpoint,register){
  const tag=typeof value==='string'?value.trim().toLowerCase().replace(/^library\//,''):'';
  if(tag.length>150||!/^(?:[a-z0-9][a-z0-9_-]*\/)?[a-z0-9][a-z0-9._-]*(?::[a-z0-9][a-z0-9._-]*)?$/.test(tag))
   throw Error('Enter an Ollama registry model name and optional tag.');
  const model=tag.includes(':')?tag:tag+':latest';
  if(job?.state==='running'){
   if(job.model!==model||job.endpoint!==endpoint)throw Error('A model download is already running.');
   return status();
  }
  const current={model,endpoint,state:'running',progress:null,message:'Checking installed models…'};
  job=current;
  void (async()=>{
   try{
    if(!await modelInstalled(model,endpoint)){
     current.message='Downloading model weights…';
     await pullModel(model,progress=>{current.progress=progress;},endpoint);
    }
    current.progress=100;
    current.message='Checking llama.cpp compatibility…';
    try{current.message=await register(model);}
    catch{current.message='Installed in Ollama. Use Reuse installed models to check llama.cpp compatibility.';}
    current.state='complete';
   }catch{
    current.state='failed';
    current.message='Ollama did not confirm the download. Check the model tag, connection and disk space, then retry.';
   }
  })();
  return status();
 }
 function status(){
  if(!job)return null;
  const {model,state,progress,message}=job;
  return {model,state,progress,message};
 }
 return {start,status};
}
module.exports={create};
