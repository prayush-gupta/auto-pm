'use strict';

const fs=require('node:fs');
const os=require('node:os');
const read=path=>{try{return fs.readFileSync(path,'utf8').trim();}catch{return '';}};
const list=path=>{try{return fs.readdirSync(path);}catch{return [];}};
const gib=1024**3;
// Registry metadata reviewed against the exact Ollama tag pages. Resource
// estimates assume one active request, not the entire advertised window.
const catalog=[
 ['qwen3:4b','assistant',2.5,10,6,256,8,true,false,true,
  ['intake','research','webResearch','writer','reviewer','assistant','criteria','backlog','groom','regroom'],
  'Requirements, research, documentation, planning, grooming and blockers. Human review required. Qwen 2.5 Coder 14B also produced planning and grooming drafts. Independent coding and review unqualified.'],
 ['qwen3-coder:30b','develop',19,32,24,256,16,true,false,true,
  ['architecture','develop','remediate','qa_stage_one'],'Supervised edits only. Qwen3 Coder latest passed small changes and a CUDA defect test. Verify tag, runtime and memory. Autonomous delivery and review unqualified.'],
 ['gemma3:4b','reviewer',3.4,12,8,128,8,false,true,false,[],'Vision and document review'],
 ['llama3.2:1b','assistant',1.3,6,3,128,4,true,false,true,
  ['intake','research','webResearch','writer','reviewer','assistant','criteria','backlog','groom','regroom'],
  'Compact draft assistant, supervise research and planning'],
 ['qwen2.5-coder:1.5b','develop',.986,6,3,32,4,true,false,true,
  ['architecture','develop','remediate','qa_stage_one'],'Compact code assistance, supervise every change'],
 ['nomic-embed-text:v1.5','embedding',.274,3,1,2,2,false,false,false,[],'Embeddings']
].map(([model,role,size,ram,vram,context,active,tools,vision,llama,agents,uses])=>({
 toolId:'ollama',model,role,agents,uses,downloadBytes:Math.round(size*1e9),ram,vram,context,active,tools,vision,
 ollama:true,llama,opencode:tools?'experimental':'unsuitable',quant:role==='embedding'?'F16':model==='llama3.2:1b'?'Q8_0':'Q4_K_M',
 verified:'2026-12-13',reference:'https://ollama.com/library/'+model
}));

let gpuCache;
function hostGPUs(){
 if(gpuCache?.expires>Date.now())return gpuCache.devices;
 const devices=[];
 try{
  const program=process.platform==='win32'?require('node:path').join(process.env.SystemRoot,'System32','nvidia-smi.exe'):'/usr/bin/nvidia-smi';
  const data=require('node:child_process').execFileSync(program,['--query-gpu=name,memory.total','--format=csv,noheader,nounits'],
   {windowsHide:true,encoding:'utf8',stdio:['ignore','pipe','ignore']});
  for(const line of data.trim().split(/\r?\n/)){
   const match=/^(.+),\s*(\d+)$/.exec(line);
   if(match)devices.push({name:match[1],vramBytes:Number(match[2])*1024**2,available:null});
  }
 }catch{}
 gpuCache={devices,expires:Date.now()+60000};
 return devices;
}

function measure(reported,endpoint=process.env.OLLAMA_URL){
 if(reported)return {cpu:null,ramBytes:null,diskFreeBytes:null,gpus:[],...reported,status:'reported',basis:'user_reported'};
 let local=false;
 try{local=['127.0.0.1','localhost','[::1]'].includes(new URL(endpoint).hostname);}catch{}
 const host=local&&!fs.existsSync('/.dockerenv')&&!fs.existsSync('/run/.containerenv');
 const [quota,period]=read('/sys/fs/cgroup/cpu.max').split(' ').map(Number);
 const memory=Number(read('/sys/fs/cgroup/memory.max'));
 const ramBytes=memory>0?Math.min(memory,os.totalmem()):os.totalmem();
 const cpu=quota>0&&period>0?Math.min(os.availableParallelism(),quota/period):os.availableParallelism();
 let diskFreeBytes=null;
 try{const volume=fs.statfsSync(host?(process.env.OLLAMA_MODELS||os.homedir()):'/');diskFreeBytes=volume.bavail*volume.bsize;}catch{}
 const gpus=list('/proc/driver/nvidia/gpus').map(device=>({
  name:/^Model:\s*(.+)$/m.exec(read('/proc/driver/nvidia/gpus/'+device+'/information'))?.[1]||null,
  vramBytes:null,available:fs.existsSync('/dev/nvidiactl')&&fs.existsSync('/dev/nvidia0')
 }));
 if(!gpus.length&&(fs.existsSync('/dev/nvidia0')||list('/dev/dri').some(name=>/^renderD\d+$/.test(name))))
  gpus.push({name:null,vramBytes:null,available:true});
 const detected=host?hostGPUs():[];
 return {status:'detected',basis:host?'host':'container',cpu,ramBytes,diskFreeBytes,gpus:detected.length?detected:gpus};
}

function recommend(hardware,inventory=[],requiredTokens=0){
 const {ramBytes,diskFreeBytes,cpu,gpus=[],basis}=hardware;
 const names=new Set(inventory.map(x=>typeof x==='string'?x:x.model));
 const cores=Number(cpu);
 const gpu=Math.max(0,...gpus.filter(g=>g.available!==false).map(g=>g.vramBytes||0));
 const candidates=catalog.map(item=>{
  const {model,downloadBytes,ram,vram,active}=item;
  const installed=names.has(model);
  const limited=ramBytes!=null&&ramBytes<ram*gib||cpu!=null&&cores<2||
   !installed&&diskFreeBytes!=null&&diskFreeBytes<downloadBytes*1.2||requiredTokens>item.context*1024;
  const uncertain=!ramBytes||!installed&&!diskFreeBytes||!cores||requiredTokens>active*1024;
  const fit=limited?'Limited':uncertain?'Unknown':gpu>=vram*gib?'GPU candidate, confirm availability':'CPU or partial offload, verify speed';
  const source=basis==='host'?'Measured host':basis==='user_reported'?'Reported host':'Container only, verify inference host';
  const reason=[item.uses,source,fit,installed?'Installed':(downloadBytes/1e9)+' GB download',
   ram+' GiB RAM, '+vram+' GiB preferred VRAM at '+active+'K context',item.quant,
   item.context+'K advertised',item.llama?'Ollama + llama.cpp after GGUF verification':'Ollama only in Auto-PM',
   'OpenCode '+item.opencode].join(' \u00b7 ');
  return {...item,fit,installed,reason,recommended:false};
 });
 // One suggestion per setup role. Prefer a usable existing installation.
 for(const role of new Set(candidates.map(item=>item.role))){
  const options=candidates.filter(item=>item.role===role&&item.fit!=='Limited');
  const choice=options.find(item=>item.installed)||options[0];
  if(choice)choice.recommended=true;
 }
 return candidates;
}

module.exports={measure,recommend};
