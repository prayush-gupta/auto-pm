const {fetch}=require('./http-client.cjs');
const {probeSearch}=require('./web-research.cjs');

const ALLOWED={
  workspace:'auto-pm-workspace-web-1',
  ddgs:'auto-pm-workspace-ddgs-1',
  degoog:'auto-pm-workspace-degoog-1',
  postgres:'auto-pm-journey-postgres-1',
};
const HOST_HELPERS=new Set(['stackControl','rag']);

function controlUrl(){
  return (process.env.STACK_CONTROL_URL||'http://host.docker.internal:8791').replace(/\/$/,'');
}

async function ping(name,url,headers={},options={}){
  const started=Date.now();
  try{
    const response=await fetch(url,{timeoutMs:3000,idleTimeoutMs:3000,...options,headers:{...headers,...options.headers},redirect:'manual'});
    let live=response.ok||['outline','openproject'].includes(name)&&[301,302,307,308,401,403].includes(response.status);
    let detail;
    if(['runner','planning'].includes(name)&&response.ok){
      const data=await response.json();
      live=data.ready===true;
      const label=name==='runner'?'Runner':'Planning';
      detail=live?label+' worker heartbeat is current':data.worker?.state==='stale'?label+' API is reachable, but its worker heartbeat is stale':label+' API is reachable, but no ready worker is reported';
    }
    return {name,ok:live,status:response.status,ms:Date.now()-started,url,...(detail?{detail}:{})};
  }catch(error){
    return {name,ok:false,status:0,ms:Date.now()-started,error:error.message.slice(0,180),url};
  }
}

const containers={
  workspace:'auto-pm-workspace-web-1',runner:'auto-pm-runner-1',
  runnerTraceRelay:'auto-pm-trace-relay-runner-events-1',otelGateway:'auto-pm-observability-autopm-gateway-1',
  outline:'outline',outlinePostgres:'outline-postgres-1',outlineRedis:'outline-redis-1',openproject:'openproject',
  sandboxApi:'n8n-sandbox-sandbox-api-1',sandboxRunner:'n8n-sandbox-sandbox-runner-1-1',
  signoz:'signoz-signoz-0',signozIngester:'signoz-ingester-1',signozClickHouse:'signoz-telemetrystore-clickhouse-0-0',
  signozPostgres:'signoz-metastore-postgres-0',signozKeeper:'signoz-telemetrykeeper-clickhousekeeper-0',
  langfuse:'langfuse-langfuse-web-1',langfuseWorker:'langfuse-langfuse-worker-1',langfusePostgres:'langfuse-postgres-1',
  langfuseRedis:'langfuse-redis-1',langfuseClickHouse:'langfuse-clickhouse-1',langfuseMinIO:'langfuse-minio-1',
  ...ALLOWED,
};
const recoveryCommands={
  ollama:'powershell -NoProfile -File .\\scripts\\restart-ollama.ps1',
  n8n:'systemctl --user list-units --type=service --all | grep -i n8n',
  n8nSqlite:'sqlite3 -readonly ~/.n8n/database.sqlite "PRAGMA quick_check;"',
  n8nTraceRelay:'systemctl --user restart autopm-n8n-traces.service',
  rag:'Restart-Service AutoPMHostServices',
  stackControl:'Restart-Service AutoPMHostServices',
  runnerSqlite:'docker restart auto-pm-runner-1',
};
const recoveryNotes={
  ollama:'Pause direct Ollama clients before restarting. On Windows, use Restart Ollama and reset lane when host control supports it. The script restarts Ollama and prints the process evidence it discovers.',
  n8n:'Run in the WSL distribution hosting n8n. Identify and restart the service that owns it using its service manager. For a manual launch, stop it and rerun the original launch command.',
  n8nSqlite:'Use the read-only check on SQLite installations. If clean, restart n8n to reopen its database. If the check reports corruption, stop n8n and follow your database backup and restore procedure.',
  n8nTraceRelay:'Run on the WSL host where the relay is installed.',
  runnerSqlite:'Pause Runner jobs before restarting its API to reopen SQLite. Preserve the database volume.',
  rag:'The Windows helper supervisor restarts this bridge automatically after a process exit. Restart here to recover only Auto-RAG. The administrator command restarts the supervisor and both helpers.',
  stackControl:'The independent Windows helper supervisor can restart host control even when host control is down. The administrator command restarts the supervisor and both helpers.',
  postgres:'Pause Workspace and n8n operations that depend on this database before restarting.',
  otelGateway:'After restarting, run scripts/obs_smoke_test.ps1 to verify trace ingestion and check both tracing backends.',
};

async function hostRequest(path,options={}){
  if(path==='/storage-review'&&!['preview','archived','measure'].includes(options.body?.action)&&
     !(['images','backups'].includes(options.body?.kind??'images')&&['archive','restore','purge'].includes(options.body?.action)))
    throw Error('Host ownership and recovery evidence unavailable');
  const key=process.env.WORKSPACE_BRIDGE_KEY||'';
  const response=await fetch((options.origin||controlUrl())+path,{
    // Restart includes process shutdown and startup. Use the installation's
    // HTTP timeout policy rather than the short health-probe deadline.
    ...(path==='/storage-review'?{timeoutMs:180000,idleTimeoutMs:180000}:
      path==='/restart-ollama'||options.recovery?{}:{timeoutMs:5000,idleTimeoutMs:3000}),
    method:options.body?'POST':'GET',
    headers:{...(key?{'X-AutoPM-Key':key}:{}),...(options.body?{'Content-Type':'application/json'}:{})},
    body:options.body&&JSON.stringify(options.body),
    redirect:'error',
  });
  const data=await response.json().catch(()=>({}));
  if(!response.ok)throw Error(data.error||('Host control returned '+response.status));
  return data;
}

function managerRequest(path,options={}){
  const destination=new URL(controlUrl());destination.port='8792';
  return hostRequest(path,{...options,origin:process.env.HOST_SERVICES_URL||destination.origin});
}

async function probe(pool){
  const rt=require('./runtime.cjs').current();
  const token=rt.runnerToken;
  const gateway=(process.env.OTEL_EXPORTER_OTLP_ENDPOINT||'http://autopm-gateway:4418').replace(/\/$/,'');
  const checks=await Promise.all([
    ping('workspace','http://127.0.0.1:'+(process.env.WORKSPACE_PORT||8780)+'/'),
    ping('ollama',rt.ollamaUrl+'/api/tags'),
    ping('n8n',rt.n8nUrl+'/healthz/readiness'),
    ping('runner',rt.runnerUrl+'/v1/health',token?{Authorization:'Bearer '+token}:{}),
    ping('planning',(process.env.PLANNING_URL||'http://autopm-planning-v2:8780').replace(/\/$/,'')+'/health'),
    probeSearch(rt),
    ping('rag',rt.rag.indexerUrl+'/health'),
    ping('outline',(process.env.OUTLINE_URL||'http://host.docker.internal:3000')+'/'),
    ping('openproject',(process.env.OPENPROJECT_URL||'http://host.docker.internal:8080')+'/health_checks/default'),
    ping('signoz',process.env.SIGNOZ_HEALTH_URL||'http://host.docker.internal:3301/api/v1/health'),
    ping('langfuse',process.env.LANGFUSE_HEALTH_URL||'http://host.docker.internal:3100/api/public/health'),
    ping('otelGateway',gateway+'/v1/traces',{}, {method:'POST',headers:{'Content-Type':'application/json'},body:'{"resourceSpans":[]}'}),
    ping('stackControl',controlUrl()+'/health'),
    (async()=>{
      const started=Date.now();
      try{
        await pool.query({text:'SELECT 1',query_timeout:3000});
        return {name:'postgres',ok:true,ms:Date.now()-started,detail:'Workspace SQL query succeeded'};
      }catch{
        return {name:'postgres',ok:false,ms:Date.now()-started,error:'Workspace SQL query failed'};
      }
    })(),
    hostRequest('/health').catch(()=>({})),
    hostRequest('/services').catch(()=>({})),
    managerRequest('/health').catch(()=>({})),
  ]);
  const manager=checks.pop();
  const inventory=checks.pop().containers;
  const host=checks.pop();
  const probed=Object.fromEntries(checks.flat().map(item=>[item.name,item]));
  if(process.env.AUTO_PM_PLANNING_SLICE==='1'&&process.env.WORKSPACE_BRIDGE_KEY)
    probed.lifecyclePoll=require('./lifecycle-monitor.cjs').monitor.status();
  probed.runnerSqlite={...probed.runner,ok:probed.runner.status===200?true:null,detail:probed.runner.status===200?'Runner health query read its SQLite job store':'SQLite query could not be confirmed'};
  const services={};
  for(const name of new Set([...Object.keys(probed),...Object.keys(containers),'n8nSqlite','n8nTraceRelay'])){
    const container=containers[name];
    const state=inventory?.[container];
    const item=probed[name]??(state?{ok:/^Up\b/.test(state)&&!state.includes('(unhealthy)'),detail:'Container: '+state}:
      {ok:inventory&&container?false:null,detail:inventory&&container?'Container not found on this host':'No direct probe from Workspace'});
    services[name]={...item,command:recoveryCommands[name]||(container?'docker restart '+container:null),
      recovery:recoveryNotes[name]};
    const managed=HOST_HELPERS.has(name)&&manager.helpers?.[name];
    if(managed)Object.assign(services[name],{manager:'AutoPMHostServices',automaticRestart:managed.automaticRestart,
      restarts:managed.restarts,lastFailure:managed.lastFailure,
      detail:(item.detail||'Windows helper')+' · Automatic recovery '+(managed.automaticRestart?'enabled':'disabled')+
        ' · '+managed.restarts+' restarts'+(managed.lastFailure?' · Last failure: '+managed.lastFailure:'')});
  }
  services.hostServices={ok:manager.ok===true,detail:manager.ok===true?'Windows helper supervisor is reachable; Windows SCM starts it automatically and recovers failures':'The independent Windows helper supervisor is unreachable; Windows SCM should recover it',
    command:'Restart-Service AutoPMHostServices',recovery:'Run this administrator command on Windows only if automatic supervisor recovery does not restore it. Both helpers are supervised in the installation owner session.'};
  return {at:new Date().toISOString(),services,restartable:[...(host.restartable??[]).filter(name=>Object.hasOwn(ALLOWED,name)),
      ...(manager.restartable??[]).filter(name=>HOST_HELPERS.has(name))],
    ollamaRestart:host.ollamaRestart===true&&isWindowsOllamaTarget(rt.ollamaUrl)};
}

function isWindowsOllamaTarget(url){
  const endpoint=new URL(url);
  return ['host.docker.internal','localhost','127.0.0.1'].includes(endpoint.hostname)&&
    endpoint.protocol==='http:'&&endpoint.port==='11434';
}

async function restartOllama(url){
  if(!isWindowsOllamaTarget(url))
    throw Error('The configured Ollama endpoint is outside the Windows host restart target.');
  if(!process.env.WORKSPACE_BRIDGE_KEY)throw Error('An authenticated host-control connection is required.');
  return hostRequest('/restart-ollama',{body:{}});
}

async function canRestartOllama(url){
  return (await ollamaRestartStatus(url)).canReset;
}

async function ollamaRestartStatus(url){
  if(!process.env.WORKSPACE_BRIDGE_KEY)return {canReset:false,resetUnavailableReason:'Workspace bridge authentication is not configured.'};
  if(!isWindowsOllamaTarget(url))return {canReset:false,resetUnavailableReason:'The configured Ollama endpoint is outside the Windows host restart target.'};
  try{
    const host=await hostRequest('/health');
    return host.ollamaRestart===true?{canReset:true}:{canReset:false,resetUnavailableReason:'The host-control helper is running without authenticated Windows Ollama restart support.'};
  }catch{return {canReset:false,resetUnavailableReason:'The Windows host-control helper is unreachable. Start tools/stack_control.py on the Windows host with the Workspace bridge key, then select Check lane.'};}
}

async function restart(name){
  if(HOST_HELPERS.has(name))return managerRequest('/restart',{body:{service:name},recovery:true});
  if(!Object.hasOwn(ALLOWED,name))throw Error('Choose a workspace-managed service to restart.');
  const key=process.env.WORKSPACE_BRIDGE_KEY||'';
  const response=await fetch(controlUrl()+'/restart',{
    method:'POST',
    headers:{'Content-Type':'application/json',...(key?{'X-AutoPM-Key':key}:{})},
    body:JSON.stringify({service:name}),
    redirect:'error',
  });
  const data=await response.json().catch(()=>({}));
  if(!response.ok)throw Error(data.error||('Host control returned '+response.status));
  return data;
}

async function testRuntime(service,input){
 const runtime=require('./runtime.cjs'),saved=runtime.current();
 const fields={workflows:['n8nUrl'],models:['ollamaUrl'],executor:['runnerUrl','runnerToken'],research:['ddgsUrl','degoogUrl','degoogApiKey'],knowledge:['indexerUrl']};
 if(!Object.hasOwn(fields,service))throw Error('Unknown service.');
 const draft=Object.fromEntries(fields[service].filter(key=>typeof input?.[key]==='string').map(key=>[key,input[key]]));
 const rt=runtime.mergeIncoming(service==='knowledge'?{rag:draft}:draft);
 // Never forward a stored secret to a new address during a draft test.
 for(const [url,key] of [['runnerUrl','runnerToken'],['degoogUrl','degoogApiKey']]){
  if(rt[url]!==saved[url]&&rt[key]&&(!draft[key]||draft[key]==='••••'))throw Error('Enter a credential for the new address.');
 }
 const checks=service==='research'?await probeSearch(rt):[
  await ({workflows:()=>ping('n8n',rt.n8nUrl+'/healthz/readiness'),
   models:()=>ping('ollama',rt.ollamaUrl+'/api/tags'),
   knowledge:()=>ping('rag',rt.rag.indexerUrl+'/health'),
   executor:()=>ping('runner',rt.runnerUrl+'/v1/health',rt.runnerToken?{Authorization:'Bearer '+rt.runnerToken}:{})})[service]()
 ];
 return {services:Object.fromEntries(checks.map(({name,ok})=>[name,{ok}]))};
}
module.exports={testRuntime,probe,restart,restartOllama,canRestartOllama,ollamaRestartStatus,ALLOWED,controlUrl,hostRequest};
