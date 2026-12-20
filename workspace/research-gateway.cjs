const {researchQuestion}=require('./web-research.cjs');
const {clean,hash}=require('./services.cjs');
const {eligibility}=require('./evidence-library.cjs');
const inFlight=new Map();
const {containsCredential}=require('./guidance-reference.cjs');

const purposes=new Set(['competitor','market','pricing','technical','regulatory','other']);
const sourceLimits={quick:8,standard:20,deep:40};

function extractQuery(value){
  if(typeof value==='string')return value;
  if(Array.isArray(value))return value.map(extractQuery).filter(Boolean).join(' ');
  if(value&&typeof value==='object'){
    for(const key of ['query','q','search','search_query','public_query']){
      if(typeof value[key]==='string'||Array.isArray(value[key]))return extractQuery(value[key]);
    }
  }
  return '';
}

function publicQuery(value){
  const query=extractQuery(value).normalize('NFKC').replace(/\s+/g,' ').trim();
  if(!query)throw Error('Invalid public search query');
  return query.slice(0,240);
}
function tryPublicQuery(value){
  try{return {ok:true,query:publicQuery(value)}}
  catch(error){return {ok:false,query:'',reason:error.message}}
}

function researchPurpose(value){
  const raw=typeof value==='string'?value.trim().toLowerCase().replace(/[_-]+/g,' '):'';
  if(purposes.has(raw))return raw;
  if(/compet/.test(raw))return 'competitor';
  if(/pric|financ|cost|revenue/.test(raw))return 'pricing';
  if(/market|industr/.test(raw))return 'market';
  if(/regulat|legal|complian/.test(raw))return 'regulatory';
  if(/tech/.test(raw))return 'technical';
  return 'other';
}

const queryKey=query=>query.toLowerCase().replace(/[?.!]+$/,'').trim();
const terms=value=>value.normalize('NFKC').toLowerCase().match(/[\p{L}\p{N}]+/gu)??[];
function overlaps(query,text,span){
  const words=terms(text).join(' ');
  const tokens=terms(query);
  return tokens.some((_,i)=>i+span<=tokens.length&&
    (' '+words+' ').includes(' '+tokens.slice(i,i+span).join(' ')+' '));
}

async function research(project,request,persist,question=request.query){
  const key=JSON.stringify([project.id,queryKey(publicQuery(request.query))]);
  const previous=inFlight.get(key);
  const work=(previous??Promise.resolve()).catch(()=>{}).then(()=>runResearch(project,request,persist,question));
  inFlight.set(key,work);
  try{return await work;}finally{if(inFlight.get(key)===work)inFlight.delete(key);}
}

async function runResearch(project,request,persist,question){
  const purpose=researchPurpose(request.purpose);
  const depth=Object.hasOwn(sourceLimits,request.depth)?request.depth:'standard';
  const max_sources=Number.parseInt(request.max_sources??20,10);
  if(request.project_id!==project.id||!Number.isInteger(max_sources)||max_sources<1||max_sources>40){
    throw Error('Invalid research request.');
  }
  const artifact=clean(request.artifact_key,'artifact key',180);
  if(!/^[a-zA-Z0-9][a-zA-Z0-9_./-]*$/.test(artifact)||artifact.includes('..')){
    throw Error('Invalid research artifact key.');
  }
  const query=publicQuery(request.query);
  if(withheld(query,request.retained)){
    const response={findings:[],notes:'Public query withheld because it may contain private information.',unavailable:[]};
    await persist(response,{artifact,purpose,evidence:[],unavailable:[]});
    return response;
  }
  const asked=typeof question==='string'&&question.trim()&&!containsCredential(question)?question.trim().slice(0,400):query;
  const normalized=queryKey(query);
  const cacheKey=JSON.stringify([normalized,depth,max_sources,purpose,...(project.content.settings?.agentModels?.webResearch?[project.content.settings.agentModels.webResearch]:[])]);
  const journal=project.content.researchJournal??={evidence:[],cache:{},calls:{}};
  const now=Date.now();
  const window=journal.callWindows??={};
  const budgetKey=request.run??artifact;
  const prior=window[budgetKey];
  const count=prior&&(request.run||now-prior.started<86400000)?prior.count:0;
  const configuredLimit=Number(require('./execution-settings.cjs').resolve(project.content.settings).maxResearchCalls ?? 40);
  const limit=Number.isSafeInteger(configuredLimit)&&configuredLimit>=0?configuredLimit:40;
  const configuredDays=Number(require('./execution-settings.cjs').resolve(project.content.settings).researchCacheTtlDays ?? 14);
  const ttl=(Number.isFinite(configuredDays)&&configuredDays>=0?configuredDays:14)*86400000;
  const cached=journal.cache[cacheKey];
  const maxAge=purpose==='pricing'?Math.min(ttl,86400000):ttl;
  const active=id=>!eligibility(journal.evidence.find(record=>record.evidence_id===id),now);
  const sameRun=Boolean(request.run&&request.run===cached?.run);
  const fresh=cached?.question===asked&&(sameRun||!cached.response.unavailable.length&&cached.response.findings.length&&now-cached.at<maxAge)&&cached.response.findings.every(item=>active(item.evidence_id));
  const searches=journal.searches??={};
  const searchKey=JSON.stringify([normalized,depth,max_sources,purpose]);
  const saved=searches[searchKey];
  const reusable=saved&&(saved.evidence.length&&now-saved.at<maxAge||request.run&&request.run===saved.run)&&
    saved.ids.every(active)?saved:null;
  if(!fresh&&!reusable&&(!require('./execution-settings.cjs').resolve(project.content.settings).researchEnabled||count>=limit)){
    const response={findings:[],notes:'Public research disabled or its call limit reached. Label unsupported claims as assumptions.',unavailable:[]};
    await persist(response,{artifact,purpose,evidence:[],unavailable:[],limitReached:true});
    return response;
  }

  let response=cached?.response;
  if(!fresh){
    if(!reusable){
      window[budgetKey]={started:count?prior.started:now,count:count+1};
      journal.calls[artifact]=(journal.calls[artifact]??0)+1;
      await persist(null,{artifact,purpose,reserved:true});
    }
    const records=new Map();
    let checkpointError;
    const checkpoint=async (sources,unavailable,notes)=>{
      for(const source of sources){
        const excerpt=source.excerpt??source.snippet;
        const digest=source.excerpt_hash??hash(excerpt);
        const existing=journal.evidence.find(row=>row.url===source.url&&row.excerpt_hash===digest&&row.purpose===purpose&&!eligibility(row));
        if(existing){records.set(source.id,existing);continue}
        const record={evidence_id:'EV-'+String(journal.evidence.length+1).padStart(3,'0'),
          url:source.url,title:source.title,snippet:source.snippet,excerpt,excerpt_hash:digest,
          query,purpose,artifact_key:artifact,retrieved_at:source.retrieved_at??new Date().toISOString(),
          retrieved_by_agent:'web search agent',confidence:source.excerpt?'medium':'low',
          kind:source.excerpt?'official_excerpt':'search_snippet',providers:[...new Set(source.providers)],manual:false};
        journal.evidence.push(record);
        records.set(source.id,record);
      }
      const ids=sources.map(source=>records.get(source.id).evidence_id);
      searches[searchKey]={at:Date.now(),run:request.run,ids,evidence:sources,unavailable,notes};
      try{await persist(null,{artifact,purpose,retrieved:ids});}
      catch(error){checkpointError=error;delete searches[searchKey];throw error;}
    };
    if(reusable)reusable.evidence.forEach((source,i)=>records.set(source.id,journal.evidence.find(row=>row.evidence_id===reusable.ids[i])));
    let result;
    try{
      result=await researchQuestion(asked,query,Math.min(max_sources,sourceLimits[depth]),{deep:depth==='deep',checkpoint,saved:reusable,investigation:request.investigation});
    }catch(error){
      if(checkpointError)throw checkpointError;
      const recovered=searches[searchKey];
      if(!recovered||!records.size)throw error;
      result={sources:recovered.evidence,findings:'Evidence was collected. Synthesis is unavailable and the question remains unresolved.',unavailable:['Evidence synthesis']};
    }
    const findings=result.sources.map(source=>records.get(source.id));
    const ids=new Map(result.sources.map((source,i)=>[source.id,findings[i].evidence_id]));
    const notes=result.findings.replace(/\[(S\d+)\]/g,(_,id)=>ids.has(id)?'['+ids.get(id)+']':'');
    response={findings,notes,unavailable:result.unavailable??[]};
    if((request.run&&!response.unavailable.includes('Evidence synthesis'))||findings.length&&!response.unavailable.length)journal.cache[cacheKey]={at:Date.now(),run:request.run,question:asked,response};
  }
  await persist(response,{artifact,purpose,evidence:response.findings.map(item=>item.evidence_id),unavailable:response.unavailable});
  return response;
}

function withheld(query,retained){
  const privateOverlap=retained?.sources.some(({excerpt,title})=>
    overlaps(query,excerpt,3)||overlaps(query,title,Math.min(3,Math.max(1,terms(title).length))));
  return (privateOverlap||containsCredential(query)||/https?:\/\/|\b(?:localhost|host\.docker\.internal)\b|\b(?:\d{1,3}\.){3}\d{1,3}\b|[\w.+-]+@[\w.-]+\.[a-z]{2,}/i.test(query));
}
module.exports={withheld,research,publicQuery,tryPublicQuery,researchPurpose,extractQuery};
