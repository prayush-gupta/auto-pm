const {fetch}=require('./http-client.cjs');
const {hash}=require('./planning-modes.cjs');
const {chat}=require('./services.cjs');

async function installedDigest(endpoint,model){
  const reply=await fetch(endpoint+'/api/tags',{redirect:'error'});
  if(!reply.ok)throw Error('Ollama model inventory is unavailable.');
  const {models}=await reply.json();
  const digest=models?.find(row=>[model,model+':latest'].includes(row.name)&&!row.remote_model&&!row.remote_host)?.digest;
  if(!digest)throw Error('The installed Ollama model digest is unavailable.');
  return digest;
}

const stageVersions={extraction:{prompt:'requirement-extract-v4',schema:1},
  blueprint:{prompt:'epic-topdown-v1',schema:1},placement:{prompt:'epic-placement-v1',schema:1},
  overlap:{prompt:'epic-overlap-v1',schema:1},ownership:{prompt:'epic-ownership-v1',schema:1}};
function canonicalInput(value){
  if(typeof value==='string')return value.normalize('NFKC').replace(/\s+/gu,' ').trim();
  if(Array.isArray(value))return value.map(canonicalInput);
  if(value&&typeof value==='object')return Object.fromEntries(Object.keys(value).sort()
    .filter(key=>!['created_at','updated_at','decided_at','runId','runKey','timestamp'].includes(key))
    .map(key=>[key,canonicalInput(value[key])]));
  return value;
}
const fingerprint=(stage,inputs,model,versions=stageVersions)=>hash([stage,versions[stage],model,canonicalInput(inputs)]);
function stageOutput(value){
  if(Array.isArray(value))return value.map(stageOutput);
  if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value)
    .filter(([key])=>!['reason','rationale','title','aliases','creationReason','assignmentReason','error'].includes(key))
    .map(([key,item])=>[key,stageOutput(item)]));
  return value;
}
function planningInference(db,projectId,runKey,infer=chat,{model='injected',bypass=false,
  ttlDays=Number(process.env.AUTO_PM_EPIC_CACHE_TTL_DAYS??30),versions=stageVersions,now=()=>Date.now()}={}){
  if(!Number.isFinite(ttlDays)||ttlDays<=0)throw Error('Invalid Epic checkpoint TTL.');
  const namespace='validated-stages-v1',stats={reused:0,checked:0,modelCalls:0,stages:{}};
  const stageStats=stage=>stats.stages[stage]??=( {reused:0,checked:0,failed:0} );
  const wrapped=async(...args)=>{stats.modelCalls++;return infer(...args);};
  wrapped.stats=stats;wrapped.model=model;wrapped.versions=versions;wrapped.bypass=bypass;wrapped.usedKeys=new Set();
  wrapped.key=(stage,inputs)=>fingerprint(stage,inputs,model,versions);
  wrapped.lookup=async(stage,inputs)=>{
    if(wrapped.bypass&&stage!=='extraction')return null;
    const key=wrapped.key(stage,inputs);
    const {rows}=await db.query('SELECT response FROM pm_planning.epic_planning_checkpoints WHERE project_id=$1 AND run_key=$2 AND batch_key=$3',
      [projectId,namespace,key]);
    const entry=rows[0]?.response;
    if(!entry||entry.validated!==true||now()-entry.lastUsed>ttlDays*86400000)return null;
    entry.lastUsed=now();
    await db.query('UPDATE pm_planning.epic_planning_checkpoints SET response=$4 WHERE project_id=$1 AND run_key=$2 AND batch_key=$3',
      [projectId,namespace,key,JSON.stringify(entry)]);
    stats.reused++;
    stageStats(stage).reused++;
    wrapped.usedKeys.add(key);
    return {value:entry.value};
  };
  wrapped.save=async(stage,inputs,value)=>{
    const key=wrapped.key(stage,inputs),entry={validated:true,value,lastUsed:now(),resultHash:hash(canonicalInput(stageOutput(value)))};
    await db.query(`INSERT INTO pm_planning.epic_planning_checkpoints(project_id,run_key,batch_key,response)
      VALUES ($1,$2,$3,$4) ON CONFLICT (project_id,run_key,batch_key) DO UPDATE SET response=excluded.response`,
      [projectId,namespace,key,JSON.stringify(entry)]);
    stats.checked++;
    stageStats(stage).checked++;
    wrapped.usedKeys.add(key);
  };
  wrapped.failed=async(stage,inputs,value)=>{
    stageStats(stage).failed++;
    wrapped.usedKeys.add(wrapped.key(stage,inputs));
    await db.query(`INSERT INTO pm_planning.epic_planning_checkpoints(project_id,run_key,batch_key,response)
      VALUES ($1,$2,$3,$4) ON CONFLICT (project_id,run_key,batch_key) DO UPDATE SET response=excluded.response`,
      [projectId,'failed-stages-v1',wrapped.key(stage,inputs),JSON.stringify({failed:true,value,lastUsed:now()})]);
  };
  wrapped.failure=async(stage,inputs)=>{
    if(wrapped.bypass)return null;
    const {rows}=await db.query('SELECT response FROM pm_planning.epic_planning_checkpoints WHERE project_id=$1 AND run_key=$2 AND batch_key=$3',
      [projectId,'failed-stages-v1',wrapped.key(stage,inputs)]);
    const entry=rows[0]?.response;
    if(!entry?.failed||now()-entry.lastUsed>ttlDays*86400000)return null;
    entry.lastUsed=now();
    wrapped.usedKeys.add(wrapped.key(stage,inputs));
    await db.query('UPDATE pm_planning.epic_planning_checkpoints SET response=$4 WHERE project_id=$1 AND run_key=$2 AND batch_key=$3',
      [projectId,'failed-stages-v1',wrapped.key(stage,inputs),JSON.stringify(entry)]);
    return {value:{...entry.value,noProgress:true}};
  };
  wrapped.stage=async(stage,inputs,compute)=>{
    const hit=await wrapped.lookup(stage,inputs);
    if(hit)return hit.value;
    const failed=await wrapped.failure(stage,inputs);
    if(failed)throw Object.assign(Error('Unchanged planning inputs previously failed validation. Review the draft or update the source inputs.'),
      {code:'EPIC_NO_PROGRESS',stage,requiredAction:failed.value.error});
    let value;
    try{value=await compute();} // Callers normalize and validate before returning.
    catch(error){
      if(error.code==='INVALID_MODEL_JSON'||/Invalid|blueprint Epic|Duplicate blueprint|Planning response/.test(error.message))
        await wrapped.failed(stage,inputs,{error:error.message,needsReview:true});
      throw error;
    }
    if(!value?.needsReview&&value?.relationship!=='NEEDS_REVIEW')await wrapped.save(stage,inputs,value);
    return value;
  };
  wrapped.evict=async()=>{
    for(const key of [namespace,'failed-stages-v1'])await db.query(`DELETE FROM pm_planning.epic_planning_checkpoints
      WHERE project_id=$1 AND run_key=$2 AND (response->>'lastUsed')::numeric < $3`,
      [projectId,key,now()-ttlDays*86400000]);
  };
  return wrapped;
}

async function stageItems(infer,stage,items,input,compute,size=16){
  if(stage==='placement')size=Number(process.env.AUTO_PM_EPIC_PLACEMENT_BATCH_SIZE??size);
  if(!Number.isInteger(size)||size<1||size>256)throw Error('Invalid Epic placement batch size.');
  if(!items.length)return [];
  if(!infer.lookup){
    const result=[];
    for(let offset=0;offset<items.length;offset+=size)result.push(...await compute(items.slice(offset,offset+size)));
    return result;
  }
  const values=new Map(),missing=[];
  for(const item of items){
    const hit=await infer.lookup(stage,input(item));
    const failed=!hit&&infer.failure?await infer.failure(stage,input(item)):null;
    if(hit||failed)values.set(item,(hit??failed).value);else missing.push(item);
  }
  for(let offset=0;offset<missing.length;offset+=size){
    const batch=missing.slice(offset,offset+size),results=await compute(batch);
    if(results.length!==batch.length)throw Error('Incomplete validated stage batch.');
    for(let i=0;i<batch.length;i++){
      const value=results[i];values.set(batch[i],value);
      if(!value?.needsReview&&value?.relationship!=='NEEDS_REVIEW'&&value?.status!=='UNCLEAR')
        await infer.save(stage,input(batch[i]),value);
      else if(infer.failed)await infer.failed(stage,input(batch[i]),value);
    }
  }
  return items.map(item=>values.get(item));
}
module.exports={installedDigest,planningInference,canonicalInput,fingerprint,stageVersions,stageItems,stageOutput};
