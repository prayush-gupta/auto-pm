const modelDefaults=require('./public/execution-settings.js').modelDefaults;
const defaults={
  chatModel:process.env.CHAT_MODEL||modelDefaults.chatModel,
  chatPrompt:require('./chat-prompt.cjs').instructions,
  embedModel:process.env.EMBED_MODEL||modelDefaults.embedModel,
  ollamaUrl:localOllamaUrl(process.env.OLLAMA_URL||'http://host.docker.internal:11434'),
  n8nUrl:process.env.N8N_URL||'http://host.docker.internal:5678',
  runnerUrl:process.env.RUNNER_URL||'http://host.docker.internal:8000',
  runnerToken:process.env.AUTO_PM_TOKEN||'',
  degoogUrl:process.env.DEGOOG_URL||'http://degoog:4444',
  ddgsUrl:process.env.DDGS_URL||'http://ddgs:4479',
  degoogApiKey:process.env.DEGOOG_API_KEY||'',
  modelCapacities:require('./profile-capacity.cjs').normalize(JSON.parse(process.env.AUTO_PM_MODEL_CAPACITIES||'[]')),
  maxResearchCalls:Number(process.env.MAX_RESEARCH_CALLS_PER_ARTIFACT||40),
  researchCacheTtlDays:Number(process.env.RESEARCH_CACHE_TTL_DAYS||14),
  rag:{
    intervalMinutes:process.env.AUTO_PM_RAG_INTERVAL_MINUTES?.trim()&&Number.isInteger(Number(process.env.AUTO_PM_RAG_INTERVAL_MINUTES))?Number(process.env.AUTO_PM_RAG_INTERVAL_MINUTES):360,
    indexerUrl:process.env.RAG_INDEXER_URL||'http://host.docker.internal:8790',
    corpus:process.env.AUTO_PM_RAG_CORPUS||'/corpus',
    autoRagRoot:process.env.AUTO_RAG_ROOT||'',
    memoryModel:'',
    embedModels:'',
    questions:10,
  },
};

let state=structuredClone(defaults),settingsGeneration=0,settingsLoaded=false;
let configurationStatus={state:'loading',ready:false,error:null};
const secrets=['runnerToken','degoogApiKey'];

function httpUrl(value,field){
  let url;
  try{url=new URL(String(value||''))}catch{throw Error('Invalid '+field)}
  if(!['http:','https:'].includes(url.protocol)||url.username||url.password)throw Error('Invalid '+field);
  return url.href.replace(/\/$/,'');
}

function localOllamaUrl(value){
  const endpoint=httpUrl(value,'Ollama URL');
  const url=new URL(endpoint);
  const host=url.hostname;
  if(!['localhost','127.0.0.1','[::1]','ollama','host.docker.internal'].includes(host)||
     url.pathname!=='/'||url.search||url.hash)throw Error('Ollama URL must address the local service');
  return endpoint;
}

function normalize(raw={}){
  const rag={...defaults.rag,...(raw.rag&&typeof raw.rag==='object'?raw.rag:{})};
  const interval=Number(rag.intervalMinutes);
  if(!Number.isInteger(interval)||interval<0||interval>10080||(interval>0&&interval<30)){
    throw Error('Index interval must be 0 (off) or 30–10080 minutes.');
  }
  const questions=Number(rag.questions);
  if(!Number.isInteger(questions)||questions<1||questions>200)throw Error('Tuning questions must be 1–200.');
  const inferenceRuntime=raw.inferenceRuntime??'ollama';
  if(!['ollama','llama.cpp'].includes(inferenceRuntime))throw Error('Choose Ollama or llama.cpp.');
  const localArtifacts=raw.localArtifacts??[];
  if(!Array.isArray(localArtifacts)||localArtifacts.some(a=>typeof a?.name!=='string'||!['revision','id'].every(k=>/^[a-f0-9]{64}$/.test(a[k]))))throw Error('Invalid local model registration.');
  const modelParallelism=raw.modelParallelism??1;
  if(!Number.isInteger(modelParallelism)||modelParallelism<1||modelParallelism>4)throw Error('Parallel model calls must be 1–4.');
  const calls=Number(raw.maxResearchCalls??defaults.maxResearchCalls);
  const ttl=Number(raw.researchCacheTtlDays??defaults.researchCacheTtlDays);
  if(!Number.isInteger(calls)||calls<0||calls>200)throw Error('Research call budget must be 0–200.');
  if(!Number.isInteger(ttl)||ttl<0||ttl>365)throw Error('Research cache TTL must be 0–365 days.');
  const text=(key,limit)=>{
    const value=String(raw[key]??defaults[key]??'').trim();
    if(value.length>limit)throw Error(key+' is too long.');
    return value;
  };
  return {
    timeoutPolicy:require('./timeout-policy.cjs').normalize(raw.timeoutPolicy||{}),
    chatModel:text('chatModel',512)||defaults.chatModel,
    chatKeyId:require('./agent-models.cjs').normalizeAssignments({assistant:{model:text('chatModel',512)||defaults.chatModel,key_id:raw.chatKeyId??null}}).assistant.key_id,
    chatPrompt:require('./project-prompts/catalog.cjs').checkInstructions(raw.chatPrompt??defaults.chatPrompt,{maxChars:6000}),
    embedModel:text('embedModel',120)||defaults.embedModel,
    ollamaUrl:localOllamaUrl(raw.ollamaUrl||defaults.ollamaUrl),
    n8nUrl:httpUrl(raw.n8nUrl||defaults.n8nUrl,'n8n URL'),
    runnerUrl:httpUrl(raw.runnerUrl||defaults.runnerUrl,'Runner URL'),
    runnerToken:text('runnerToken',500),
    degoogUrl:httpUrl(raw.degoogUrl||defaults.degoogUrl,'DeGoog URL'),
    ddgsUrl:httpUrl(raw.ddgsUrl||defaults.ddgsUrl,'DDGS URL'),
    degoogApiKey:text('degoogApiKey',500),
    maxResearchCalls:calls,
    modelParallelism,inferenceRuntime,localArtifacts,
    modelCapacities:require('./profile-capacity.cjs').normalize(raw.modelCapacities??defaults.modelCapacities),
    researchCacheTtlDays:ttl,
    executionSettings:require('./execution-settings.cjs').normalize(raw.executionSettings??{}),
    rag:{
      intervalMinutes:interval,
      indexerUrl:httpUrl(rag.indexerUrl||defaults.rag.indexerUrl,'Auto-RAG indexer URL'),
      corpus:String(rag.corpus||defaults.rag.corpus).slice(0,400),
      autoRagRoot:String(rag.autoRagRoot||'').slice(0,400),
      memoryModel:String(rag.memoryModel||'').slice(0,120),
      embedModels:String(rag.embedModels||'').slice(0,300),
      questions,
    },
  };
}

function mask(value){return value?{set:true}: {set:false}}

function view(current=state){
  const shown={...current,rag:{...current.rag},configurationStatus:status()};
  for(const key of secrets)shown[key]=current[key]?'••••':'';
  shown.secrets=Object.fromEntries(secrets.map(key=>[key,mask(current[key])]));
  return shown;
}

function current(){return state}

function status(){return {...configurationStatus};}

async function load(pool){
  const generation=settingsGeneration;
  try{
    const row=(await pool.query({text:'SELECT settings FROM pm_workspace.app_config WHERE id=1',query_timeout:require('./timeout-policy.cjs').value('workspace.runtime.settingsRead',5000)})).rows[0];
    if(!row)throw Error('Workspace configuration row is missing');
    const next=normalize({...defaults,...(row.settings||{}),rag:{...defaults.rag,...(row.settings?.rag||{})}});
    // A settings save or newer completed load wins over an older in-flight read.
    if(generation!==settingsGeneration)return state;
    setCurrent(next);
  }catch(error){
    if(generation!==settingsGeneration)return state;
    configurationStatus={state:settingsLoaded?'stale':'unavailable',ready:settingsLoaded,
      error:'Workspace settings could not be loaded. Check the database connection, schema and saved configuration.'};
    if(!settingsLoaded)throw Object.assign(Error(configurationStatus.error),{code:'WORKSPACE_SETTINGS_UNAVAILABLE',cause:error});
    console.warn('Workspace settings refresh failed; retaining last known good settings.',error.code||error.name);
  }
  return state;
}

function mergeIncoming(body){
  const next={...state,...body,executionSettings:body.executionSettings===undefined?state.executionSettings:body.executionSettings,rag:{...state.rag,...(body.rag||{})}};
  for(const key of secrets){
    if(body[key]===undefined||body[key]===''||body[key]==='••••')next[key]=state[key];
  }
  return normalize(next);
}

async function persist(pool,next){
  if(next.chatKeyId){
    const key=(await pool.query('SELECT id FROM pm_workspace.project_api_keys WHERE managed_tool IS NULL AND project IS NULL AND parent_project_id IS NULL AND id=$1 AND deleted_at IS NULL AND sealed IS NOT NULL',[next.chatKeyId])).rows[0];
    if(!key)throw Error('Choose a configured platform API key for the Chat model.');
  }
  const result=await pool.query('UPDATE pm_workspace.app_config SET settings=settings || $1::jsonb WHERE id=1',[next]);
  if(result.rowCount===0)throw Error('Workspace settings could not be saved.');
}
function setCurrent(next){
  settingsGeneration++;settingsLoaded=true;
  configurationStatus={state:'loaded',ready:true,error:null};
  state=next;
  require('./timeout-policy.cjs').set(next.timeoutPolicy||{});
  return view();
}
async function save(pool,body){
  const next=mergeIncoming(body);
  await persist(pool,next);
  return setCurrent(next);
}

module.exports={defaults,normalize,current,view,status,load,save,mergeIncoming,persist,setCurrent};
