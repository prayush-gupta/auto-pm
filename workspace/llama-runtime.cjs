'use strict';
const {spawn}=require('node:child_process');
const {randomUUID,createHash}=require('node:crypto');
const {setTimeout:delay}=require('node:timers/promises');
const {unavailable}=require('./local-library.cjs');
const {readModelStream}=require('./model-stream.cjs');
function request(kind,body,item,stream){
 const options={...item.params,...body.options};
 const {num_ctx,num_predict,...sampling}=options;
 for(const key of Object.keys(sampling))if(!['temperature','top_p','top_k','min_p','seed','stop','repeat_penalty','frequency_penalty','presence_penalty'].includes(key))
  throw unavailable('Unsupported llama.cpp option '+key+'. Choose Ollama.');
 if(body.raw||body.template||body.context||body.suffix||body.images?.length||body.messages?.some(m=>m.images?.length||typeof m.content!=='string'))
  throw unavailable('Use Ollama for custom templates, raw prompts or images.');
 if(!num_ctx||!num_predict||num_ctx>item.context||num_ctx>item.params.num_ctx)
  throw unavailable('Lower the context limit to fit this GGUF.');
 if(body.think!==undefined&&(typeof body.think!=='boolean'||((body.think||item.reasoning)&&!item.thinking)))
  throw unavailable('The embedded template cannot apply this reasoning setting. Choose Ollama.');
 if(body.tools?.length&&!item.tools)throw unavailable('The GGUF template lacks tool support. Choose Ollama.');
 const messages=kind==='chat'&&body.messages?structuredClone(body.messages):[{role:'user',content:body.prompt}];
 for(const m of messages)for(const c of m.tool_calls||[]){
  c.type='function';
  if(typeof c.function.arguments!=='string')c.function.arguments=JSON.stringify(c.function.arguments);
 }
 const system=body.system||item.system;
 if(system&&messages[0]?.role!=='system')messages.unshift({role:'system',content:system});
 if(item.params.stop&&body.options?.stop)sampling.stop=[...new Set([].concat(item.params.stop,body.options.stop))];
 const data={...sampling,messages,stream,max_tokens:num_predict,tools:body.tools,tool_choice:body.tool_choice};
 if(stream)data.stream_options={include_usage:true};
 if(item.thinking&&body.think!==undefined)data.chat_template_kwargs={enable_thinking:body.think};
 if(body.format)data.response_format=body.format==='json'?{type:'json_object'}:{type:'json_schema',json_schema:{name:'result',strict:true,schema:body.format}};
 return data;
}
async function* frames(response,stream){
 if(!stream){yield await response.json();return;}
 const decoder=new TextDecoder();let pending='';
 for await(const chunk of response.body){
  pending+=decoder.decode(chunk,{stream:true});
  const lines=pending.split('\n');pending=lines.pop();
  for(const line of lines){
   if(!line.startsWith('data:'))continue;
   const data=line.slice(5).trim();
   if(data==='[DONE]')return;
   yield JSON.parse(data);
  }
 }
 throw Error('llama.cpp stream ended without [DONE].');
}
async function* translate(response,kind,model,stream,required){
 let finish,usage,timings;
 const calls=[];
 const line=value=>Buffer.from(JSON.stringify({model,...value})+'\n');
 for await(const part of frames(response,stream)){
  if(part.error)throw Error('llama.cpp rejected generation. Check template and request options.');
  usage=part.usage??usage;timings=part.timings??timings;
  const choice=part.choices?.[0];
  if(!choice)continue;
  finish=choice.finish_reason??finish;
  const delta=choice.delta||choice.message||{};
  for(const [i,t] of (delta.tool_calls||[]).entries()){
   const index=t.index??i;
   if(!Number.isInteger(index)||index<0||index>127)throw Error('Invalid tool call index.');
   const c=calls[index]??={type:'function',function:{name:'',arguments:''}};
   if(t.id)c.id=t.id;
   c.function.name+=t.function?.name||'';
   c.function.arguments+=t.function?.arguments||'';
  }
  const content=delta.content||'',thinking=delta.reasoning_content||delta.reasoning||'';
  yield line(kind==='chat'?{message:{content,thinking}}:{response:content,thinking});
 }
 if(!['stop','length','tool_calls'].includes(finish)||!Number.isInteger(usage?.prompt_tokens)||!Number.isInteger(usage?.completion_tokens))
  throw Error('llama.cpp did not report terminal usage.');
 if((required||finish==='tool_calls')&&!calls.length)throw Error('Missing required tool call.');
 for(const c of calls){
  if(!c?.function.name)throw Error('Missing tool name.');
  c.function.arguments=JSON.parse(c.function.arguments);
  if(!c.function.arguments||Array.isArray(c.function.arguments)||typeof c.function.arguments!=='object')throw Error('Invalid tool arguments.');
 }
 yield line({done:true,done_reason:finish,prompt_eval_count:usage.prompt_tokens,eval_count:usage.completion_tokens,
  prompt_eval_duration:Math.round(timings?.prompt_ms*1e6),eval_duration:Math.round(timings?.predicted_ms*1e6),
  ...(kind==='chat'?{message:{role:'assistant',...(calls.length?{tool_calls:calls}:{})}}:{})});
}
async function installed(){
 const path=require('node:path'),fs=require('node:fs/promises');
 const name=process.env.AUTO_PM_LLAMA_SERVER||(process.platform==='win32'?'llama-server.exe':'llama-server');
 const candidates=path.isAbsolute(name)?[name]:(process.env.PATH||'').split(path.delimiter).map(dir=>path.join(dir,name));
 for(const file of candidates){
  try{await fs.access(file,fs.constants.X_OK);if((await fs.stat(file)).isFile())return true;}catch{}
 }
 return false;
}
async function port(){
 const server=require('node:net').createServer();
 await new Promise((resolve,reject)=>server.once('error',reject).listen(0,'127.0.0.1',resolve));
 const n=server.address().port;
 await new Promise(resolve=>server.close(resolve));return n;
}
function matchesTemplate(value,digest){
 // llama-server omits the single terminal LF when reporting Jinja source.
 return typeof value==='string'&&value.length>0&&[value,value+'\n'].some(source=>
  createHash('sha256').update(source).digest('hex')===digest);
}
function launch(env=process.env,platform=process.platform,exists=require('node:fs').existsSync){
 const path=require('node:path').win32;
 const binary=env.AUTO_PM_LLAMA_SERVER||'llama-server';
 const child={...env};
 if(platform==='win32'&&path.isAbsolute(binary)){
  const dll=env.GGML_BACKEND_PATH||path.join(path.dirname(binary),'cuda_v13','ggml-cuda.dll');
  if(path.isAbsolute(dll)&&exists(dll)&&path.basename(dll).toLowerCase()==='ggml-cuda.dll'){
   child.GGML_BACKEND_PATH=dll;
   child.LLAMA_ARG_LOG_VERBOSITY??='4';
   const key=Object.keys(child).find(k=>k.toUpperCase()==='PATH')||'PATH';
   child[key]=path.dirname(dll)+';'+(child[key]||'');
  }
 }
 return {binary,env:child};
}
function deviceEvidence(log){
 const layers=Number(/offloaded (\d+)\/\d+ layers/i.exec(log)?.[1]??-1);
 const cudaMiB=[...log.matchAll(/CUDA\d+\s+model buffer size\s*=\s*([\d.]+) MiB/gi)].reduce((n,m)=>n+Number(m[1]),0);
 return {layers,cudaMiB,placement:cudaMiB>0?'CUDA':layers===0?'CPU':layers>0?'offload':'unconfirmed'};
}
async function promptTokens(server,data,fetcher,signal){
 async function post(path,body){
  const response=await fetcher(server.url+path,{method:'POST',headers:server.headers,redirect:'error',signal,body:JSON.stringify(body)});
  if(!response.ok){await response.body?.cancel();return null;}
  return response.json();
 }
 try{
  const rendered=await post('/apply-template',{...data,model:server.alias});
  if(typeof rendered?.prompt!=='string'||!rendered.prompt)return null;
  const result=await post('/tokenize',{content:rendered.prompt,add_special:true,parse_special:true});
  return Array.isArray(result?.tokens)&&result.tokens.length&&result.tokens.every(Number.isInteger)?result.tokens.length:null;
 }catch{signal.throwIfAborted();return null;}
}
async function start(item,ctx,signal,fetcher){
 const n=await port(),url='http://127.0.0.1:'+n,key=randomUUID(),alias=randomUUID();
 signal.throwIfAborted();
 let child;
 const config=launch();
 try{child=spawn(config.binary,
  ['--host','127.0.0.1','--port',String(n),'--api-key',key,'--alias',alias,'--model',item.file,'--ctx-size',String(ctx),'--parallel','1','--jinja','--no-context-shift'],
  {windowsHide:true,env:config.env,stdio:['ignore','pipe','pipe']});}
 catch{throw unavailable('Install llama-server and allow process execution on the broker host.');}
 let log='',ready=false;
 for(const pipe of [child.stdout,child.stderr])pipe.on('data',chunk=>{if(!ready)log=(log+chunk).slice(-65536);});
 let ended=false;
 const exit=new Promise(resolve=>{
  const done=()=>{ended=true;resolve(true);};
  child.once('exit',done);
  child.on('error',()=>{if(!child.pid)done();});
 });
 async function stop(){
  if(!ended)try{child.kill('SIGKILL');}catch{return false;}
  return Promise.race([exit,delay(5000,false,{ref:false})]);
 }
 const headers={Authorization:'Bearer '+key,'Content-Type':'application/json'};
 try{
  while(!ended){
   signal.throwIfAborted();
   const res=await fetcher(url+'/v1/models',{signal,redirect:'error',headers}).catch(()=>null);
   if(res?.ok){
    if(!(await res.json()).data?.some(m=>m.id===alias))throw unavailable('Unexpected llama.cpp listener. Retry on a free local port.');
    const props=await fetcher(url+'/props',{signal,redirect:'error',headers});
    const loaded=props.ok&&await props.json();
    if(!matchesTemplate(loaded.chat_template,item.template))
     throw unavailable('llama-server did not load the embedded chat template. Check Jinja support or use Ollama.');
    ready=true;
    const device=deviceEvidence(log);
    log='';
    const requested=!!config.env.GGML_BACKEND_PATH;
    if(requested&&device.placement!=='CUDA')
     console.warn('llama.cpp backend requested, CUDA offload unconfirmed. Possible CPU fallback. Check --list-devices, dependencies and VRAM.',device);
    else console.error('llama.cpp placement',device);
    return {stop,url,alias,headers,device};
   }
   await res?.body?.cancel();
   await delay(150,null,{signal});
  }
  throw unavailable('Install llama-server on the broker host and check GGUF, Jinja template and GPU capacity.');
 }catch(e){
  if(!await stop())throw Object.assign(Error('Cannot confirm llama-server exit.'),{uncertain:true});
  throw e;
 }
}
async function generate(server,data,kind,model,fetcher,signal,onActivity,callKey){
 const response=await fetcher(server.url+'/v1/chat/completions',{method:'POST',modelRequest:true,redirect:'error',signal,
  headers:{...server.headers,'X-AutoPM-Call-Key':callKey},body:JSON.stringify({...data,model:server.alias})});
 if(!response.ok){
  await response.body?.cancel();
  throw unavailable('llama.cpp returned HTTP '+response.status+'. Check the embedded template, tool support and context limit.');
 }
 const body=translate(response,kind,model,data.stream,data.tool_choice==='required'||data.tool_choice?.type==='function');
 const result=await readModelStream({body},kind,onActivity,signal);
 if(data.response_format&&!result.message?.tool_calls?.length){
  try{JSON.parse(kind==='chat'?result.message.content:result.response);}
  catch{throw unavailable('llama.cpp returned incomplete JSON. Check the schema and output limit.');}
 }
 if(data.tools?.length)for(const call of result.message?.tool_calls||[]){
  if(!data.tools.some(t=>t.function?.name===call.function.name)||
     (data.tool_choice?.function?.name&&call.function.name!==data.tool_choice.function.name))
   throw unavailable('llama.cpp returned an unexpected tool. Check the template.');
 }
 return result;
}
module.exports={launch,deviceEvidence,promptTokens,request,start,generate,installed,matchesTemplate};
