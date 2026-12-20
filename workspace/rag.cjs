const {fetch}=require('./http-client.cjs');
const fs=require('node:fs');
const path=require('node:path');
const {post}=require('./services.cjs');
const bindings=require('./connections.cjs');

const runtime=require('./runtime.cjs');
function corpusRoot(){return runtime.current().rag.corpus||process.env.AUTO_PM_RAG_CORPUS||path.join(__dirname,'..','.state','rag-corpus')}
function indexerUrl(){return (runtime.current().rag.indexerUrl||'http://host.docker.internal:8790').replace(/\/$/,'')}
function safe(name){return String(name).replace(/[^A-Za-z0-9._-]+/g,'-').slice(0,120)||'item'}

function put(root,written,rel,text){
  const key=rel.replaceAll('\\','/');
  const full=path.join(root,...key.split('/'));
  fs.mkdirSync(path.dirname(full),{recursive:true});
  fs.writeFileSync(full,text);
  written.add(key);
}

function prune(root,keep){
  if(!fs.existsSync(root))return;
  const walk=(dir,rel)=>{
    for(const ent of fs.readdirSync(dir,{withFileTypes:true})){
      if(ent.name==='.autorag')continue;
      const next=path.join(dir,ent.name);
      const key=rel?rel+'/'+ent.name:ent.name;
      if(ent.isDirectory()){
        walk(next,key);
        if(!fs.readdirSync(next).length)fs.rmdirSync(next);
      }else if(!keep.has(key.replaceAll('\\','/')))fs.unlinkSync(next);
    }
  };
  walk(root,'');
}

function writeCorpus(root,{projects=[],packages=[]}={}){
  fs.mkdirSync(root,{recursive:true});
  const written=new Set();
  for(const p of projects){
    const c=p.content||{};
    const prefix='docs/'+p.id;
    for(const source of Object.values(c.bootstrap?.approvedSources||{})){
      put(root,written,prefix+'/foundation/'+safe(source.id)+'.md','# '+source.title+'\n\nProject '+p.id+'\nApproved architecture source '+source.id+'\n\n'+source.text+'\n');
    }
    const outline=c.finalized?.outline||(!c.bootstrap?.runId?c.draft:null);
    if(outline){
      put(root,written,prefix+'/outline.md','# '+(outline.title||p.name)+'\n\nProject '+p.id+'\nState '+p.state+'\n\n'+(outline.goal||'')+'\n\n'+JSON.stringify(outline.pages||[],null,2)+'\n');
    }
    for(const [key,versions] of Object.entries(c.documentation?.artifacts||{})){
      const version=c.bootstrap?.runId?versions?.[Number(c.documentation.approved?.[key]||0)-1]:versions?.at?.(-1);
      if(!version?.body)continue;
      put(root,written,prefix+'/'+safe(key)+'.md','# '+key+'\n\nversion '+version.version+'\norigin '+(version.origin||'')+'\n\n'+version.body+'\n');
    }
    for(const page of c.pages||[]){
      put(root,written,prefix+'/pages/'+safe(page.title||page.id)+'.md','# '+(page.title||page.id)+'\n\nOutline document '+page.id+'\n');
    }
    for(const [key,item] of Object.entries(c.items||{})){
      if(!item)continue;
      const id=item.id||key;
      put(root,written,'openproject/'+safe(id)+'.md','# '+(item.title||key)+'\n\nWork package '+id+'\nType '+(item.type||'')+'\nParent '+(item.parent||'')+'\nSubject '+(item.subject||'')+'\nWorkspace project '+p.id+'\n');
    }
  }
  for(const pkg of packages){
    if(pkg==null||pkg.id==null)continue;
    put(root,written,'openproject/'+safe(pkg.id)+'.md','# '+(pkg.title||pkg.subject||pkg.id)+'\n\nWork package '+pkg.id+'\nType '+(pkg.type||'')+'\nStatus '+(pkg.status||'')+'\nRevision '+(pkg.revision||'')+'\nParent '+(pkg.parent||'')+'\nUpdated '+(pkg.updated||'')+'\n');
  }
  prune(root,written);
  return {root,files:[...written].sort()};
}

async function collect(pool){
  if(process.env.AUTO_PM_IAM_MODE==='enforce')throw Error('Use authorized project knowledge ingestion');
  const projects=(await pool.query('SELECT id,name,state,content FROM pm_workspace.features ORDER BY updated_at DESC')).rows;
  const packages=[],errors=[],requests=new Map();
  for(const p of projects){
    if(['chat','creating'].includes(p.state))continue;
    try{
      const projectId=p.content.openProject?.id;
      if(!/^[1-9]\d*$/.test(String(projectId))||!Number.isSafeInteger(Number(projectId))||!['number','string'].includes(typeof projectId))
        throw Error('Configure a valid OpenProject project before indexing snapshots.');
      const [endpoint,headers]=bindings.request(await bindings.profile(pool,p.id),'snapshots');

      const key=JSON.stringify([endpoint,headers,projectId]);
      if(!requests.has(key)){
        requests.set(key,post(endpoint,{project_id:projectId},headers).then(r=>{
          if(!Array.isArray(r.items))throw Error('Snapshot list unavailable');
          packages.push(...r.items);
        }));
      }
      await requests.get(key);
    }catch(e){errors.push({project:p.id,reason:e.message.slice(0,200)})}
  }
  return {projects,packages,errors};
}

function indexerHeaders(json=true){
  const headers=json?{'Content-Type':'application/json'}:{};
  const key=process.env.WORKSPACE_BRIDGE_KEY;
  if(key)headers['X-AutoPM-Key']=key;
  return headers;
}

async function requestIndex(force){
  const rag=runtime.current().rag;
  const r=await fetch(indexerUrl()+'/index',{method:'POST',headers:indexerHeaders(),
    body:JSON.stringify({force:force===true,memory_model:rag.memoryModel||undefined,embeds:rag.embedModels||undefined,questions:rag.questions}),
    });
  const data=await r.json().catch(()=>({}));
  if(!r.ok)throw Error(data.error||('Auto-RAG indexer returned '+r.status));
  return data;
}

async function engineSettings(){
  try{
    const r=await fetch(indexerUrl()+'/settings',{headers:indexerHeaders(false)});
    const data=await r.json().catch(()=>({}));
    if(!r.ok)return {reachable:false,error:data.error||('HTTP '+r.status)};
    return {reachable:true,...data};
  }catch(e){return {reachable:false,error:e.message.slice(0,200)}}
}

async function saveEngine(values){
  const r=await fetch(indexerUrl()+'/settings',{method:'POST',headers:indexerHeaders(),body:JSON.stringify({values})});
  const data=await r.json().catch(()=>({}));
  if(!r.ok)throw Error(data.error||('Auto-RAG settings were not saved'));
  return data;
}

async function saveIndexerConfig(){
  const rag=runtime.current().rag;
  try{
    await fetch(indexerUrl()+'/config',{method:'POST',headers:indexerHeaders(),
      body:JSON.stringify({corpus:rag.corpus,auto_rag_root:rag.autoRagRoot})});
  }catch{/* indexer may be stopped; workspace settings still persist */}
}

async function status(){
  try{
    const r=await fetch(indexerUrl()+'/health');
    const data=await r.json().catch(()=>({}));
    if(!r.ok)return {reachable:false,error:data.error||('HTTP '+r.status)};
    return {reachable:true,...data};
  }catch(e){return {reachable:false,error:e.message.slice(0,200)}}
}

async function index(pool,{force=false}={}){
  const collected=await collect(pool);
  const corpus=writeCorpus(corpusRoot(),collected);
  const job=await requestIndex(force);
  return {force:force===true,files:corpus.files.length,snapshotErrors:collected.errors,job};
}

let timer=null,startupTimer=null,started=false,running=false;
function schedule(pool){
  if(process.env.AUTO_PM_PROJECTS_ROOT){if(timer)clearInterval(timer);if(startupTimer)clearTimeout(startupTimer);timer=startupTimer=null;return;}
  if(process.env.AUTO_PM_IAM_MODE==='enforce'){if(timer)clearInterval(timer);if(startupTimer)clearTimeout(startupTimer);timer=startupTimer=null;return;}
  if(timer){clearInterval(timer);timer=null}
  if(startupTimer){clearTimeout(startupTimer);startupTimer=null}
  const minutes=Number(runtime.current().rag.intervalMinutes);
  if(!Number.isFinite(minutes)||minutes<30)return;
  const tick=async()=>{
    if(running)return;
    running=true;
    started=true;
    try{await index(pool,{force:false})}
    catch(err){console.error('Auto-RAG index skipped:',err.message)}
    finally{running=false}
  };
  if(!started)startupTimer=setTimeout(()=>{startupTimer=null;void tick()},15000);
  timer=setInterval(tick,minutes*60*1000);
}

module.exports={corpusRoot,writeCorpus,collect,index,status,schedule,safe,engineSettings,saveEngine,saveIndexerConfig};
