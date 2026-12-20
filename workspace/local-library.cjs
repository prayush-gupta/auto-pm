'use strict';
const fs=require('node:fs/promises'),path=require('node:path'),crypto=require('node:crypto');
const digest=data=>crypto.createHash('sha256').update(data).digest('hex');
const root=()=>path.resolve(process.env.AUTO_PM_MODEL_STORE||process.env.OLLAMA_MODELS||path.join(require('node:os').homedir(),'.ollama','models'));
const hex=/^[a-f0-9]{64}$/;
const cache=new Map();
const stamp=s=>[s.dev,s.ino,s.size,s.mtimeNs,s.ctimeNs].join(':');
const unavailable=message=>Object.assign(Error(message),{code:'LOCAL_MODEL_UNAVAILABLE',noRetry:true});
function blob(store,id){
 if(!hex.test(id))throw unavailable('Invalid model digest.');
 return path.join(store,'blobs','sha256-'+id);
}
// Bounded GGUF metadata reader. Tensor payloads stay in the original file.
function metadata(b,fileSize=b.length){
 let pos=0;
 function take(n){
  if(!Number.isSafeInteger(n)||n<0||pos+n>b.length)throw unavailable('Truncated or oversized GGUF metadata.');
  pos+=n;return b.subarray(pos-n,pos);
 }
 const u32=()=>take(4).readUInt32LE(),u64=()=>Number(take(8).readBigUInt64LE());
 const string=()=>take(u64()).toString();
 if(take(4).toString()!=='GGUF'||![2,3].includes(u32()))throw unavailable('Expected a single GGUF v2 or v3 with tensors.');
 const tensors=u64(),count=u64(),info=new Map();
 if(!tensors||tensors>1000000||count>100000)throw unavailable('Invalid GGUF tensor or metadata count.');
 function value(t){
  if(t===8)return string();
  if(t===9){
   const type=u32(),n=u64();
   if(type===9||n>2000000)throw unavailable('Unsupported GGUF array.');
   for(let i=0;i<n;i++)value(type);
   return;
  }
  const bytes=take([1,1,2,2,4,4,4,1,0,0,8,8,8][t]);
  return bytes.length<=4?bytes.readUIntLE(0,bytes.length):Number(bytes.readBigUInt64LE());
 }
 for(let i=0;i<count;i++)info.set(string(),value(u32()));
 const alignment=info.get('general.alignment')??32;
 if(!Number.isSafeInteger(alignment)||alignment<1||alignment>65536)throw unavailable('Invalid GGUF alignment.');
 let lastOffset=0;
 for(let i=0;i<tensors;i++){
  const name=string(),dims=u32();
  if(!name||dims<1||dims>4)throw unavailable('Invalid GGUF tensor descriptor.');
  for(let d=0;d<dims;d++)if(!u64())throw unavailable('Invalid GGUF tensor dimensions.');
  u32(); // Storage type support is checked by the selected llama.cpp build.
  const offset=u64();
  if(offset%alignment)throw unavailable('Unaligned GGUF tensor.');
  lastOffset=Math.max(lastOffset,offset);
 }
 if(Math.ceil(pos/alignment)*alignment+lastOffset>=fileSize)throw unavailable('Missing GGUF tensor data.');
 const template=info.get('tokenizer.chat_template'),arch=info.get('general.architecture');
 if(!Number.isSafeInteger(info.get(arch+'.context_length'))||!arch||info.has('split.count')||info.has('adapter.type')||arch==='clip'||info.has('clip.has_vision_encoder')||
    (info.has('general.type')&&info.get('general.type')!=='model'))throw unavailable('Only unsplit text models without adapters are supported.');
 if(typeof template!=='string'||!template.includes('messages')||!template.includes('{{'))throw unavailable('A GGUF with an embedded Jinja chat template is required.');
 return {template:digest(template),reasoning:template.includes('<think>'),thinking:template.includes('enable_thinking'),tools:template.includes('tools'),context:info.get(arch+'.context_length')};
}
async function inspect(store,id,size){
 const file=blob(store,id);
 const stat=await fs.lstat(file,{bigint:true});
 if(!stat.isFile()||Number(stat.size)!==size)throw unavailable('Weights replaced. Restore the registered blob.');
 const key=stamp(stat),prior=cache.get(file);
 if(prior?.key===key)return prior.info;
 const handle=await fs.open(file,'r');
 try{
  const header=Buffer.alloc(Math.min(size,32*1024*1024));
  const {bytesRead}=await handle.read(header,0,header.length,0);
  const info=metadata(header.subarray(0,bytesRead),size);
  const hash=crypto.createHash('sha256');
  for await(const chunk of handle.createReadStream({start:0,autoClose:false,highWaterMark:4*1024*1024}))hash.update(chunk);
  if(hash.digest('hex')!==id||stamp(await handle.stat({bigint:true}))!==key)throw unavailable('Weights digest changed. Restore the registered blob.');
  cache.set(file,{key,info});return info;
 }finally{await handle.close();}
}
const canonical=name=>name.split('/').at(-1).includes(':')?name:name+':latest';
async function entry(store,name,revision){
 const parts=canonical(name).split(':').join('/').split('/');
 if(parts.some(p=>!/^\w[\w.-]*$/.test(p)))throw unavailable('Unsupported local tag.');
 if(parts.length===2)parts.unshift('library');
 for(const [dir,registry] of [['manifests','registry.ollama.ai'],['manifests-v2','ollama.com']]){
  const data=await fs.readFile(path.join(store,dir,registry,...parts)).catch(()=>null);
  if(!data||digest(data)!==revision)continue;
  const layers=JSON.parse(data).layers;
  const models=layers.filter(l=>l.mediaType==='application/vnd.ollama.image.model');
  if(models.length!==1||layers.some(l=>!/^application\/vnd\.(ollama\.image\.(model|params|system|template|license)|docker\.distribution\.manifest\.v2\+json)$/.test(l.mediaType)))
   throw unavailable('Split weights, adapters and sidecars cannot be reused.');
  const {digest:ref,size}=models[0],id=ref.replace(/^sha256:/,'');
  const info=await inspect(store,id,size);
  let system='',params={};
  for(const layer of layers.filter(l=>/\.(system|params)$/.test(l.mediaType))){
   const key=layer.digest.replace(/^sha256:/,''),bytes=await fs.readFile(blob(store,key));
   if(digest(bytes)!==key)throw unavailable('Model instructions or parameters changed.');
   if(layer.mediaType.endsWith('.system'))system=bytes.toString();
   else params=JSON.parse(bytes);
  }
  return {name,revision,id,size,...info,system,params};
 }
 throw unavailable('Mount the matching Ollama store read-only and retry reuse.');
}
async function inventory(settings,fetcher,signal){
 const response=await fetcher(settings.ollamaUrl+'/api/tags',{redirect:'error',signal});
 if(!response.ok)throw unavailable('Restore the Ollama inventory service.');
 return (await response.json()).models.filter(m=>!m.remote_host&&!m.remote_model&&m.name!==settings.embedModel&&!/(-cloud|:cloud)$/i.test(m.name));
}
async function scan(settings,fetcher,store=root(),model){
 const entries=[],errors=[];
 for(const m of await inventory(settings,fetcher)){
  if(model&&canonical(m.name)!==canonical(model))continue;
  try{
   const response=await fetcher(settings.ollamaUrl+'/api/show',{method:'POST',redirect:'error',headers:{'Content-Type':'application/json'},body:JSON.stringify({model:m.name})});
   const caps=response.ok&&(await response.json()).capabilities;
   if(!caps?.includes('completion')||caps.includes('vision')||caps.includes('audio'))throw unavailable('Choose a text-only completion model.');
   const item=await entry(store,m.name,m.digest);
   entries.push({name:m.name,id:item.id,revision:item.revision,reasoning:caps.includes('thinking'),quant:m.details?.quantization_level});
  }catch(e){errors.push(m.name+' — '+(e.code==='LOCAL_MODEL_UNAVAILABLE'?e.message:'Check model files and read access.'));}
 }
 return {entries,errors};
}
function binding(settings,model){
 const item=settings.localArtifacts?.find(e=>e.name===canonical(model)||e.name===model);
 return {runtime:settings.inferenceRuntime||'ollama',ollamaUrl:settings.ollamaUrl,model,...item};
}
async function verify(pin,fetcher,signal,store=root(),knownTags){
 if(!pin.id)throw unavailable('Use Reuse installed models for '+pin.model+' or choose Ollama.');
 try{
  const tags=knownTags??await inventory(pin,fetcher,signal);
  if(!tags.some(m=>m.name===pin.name&&m.digest===pin.revision))throw unavailable('Tag removed or replaced. Restore the pinned revision or register a new model.');
  const item=await entry(store,pin.name,pin.revision);
  if(item.id!==pin.id)throw unavailable('Restore the pinned weights.');
  return {...item,reasoning:item.reasoning||pin.reasoning,file:blob(store,item.id)};
 }catch(e){
  signal?.throwIfAborted();
  if(e.code==='LOCAL_MODEL_UNAVAILABLE')throw e;
  throw unavailable('Restore the Ollama service and read-only model store, then retry.');
 }
}
module.exports={entry,root,scan,binding,verify,metadata,unavailable,canonical};
