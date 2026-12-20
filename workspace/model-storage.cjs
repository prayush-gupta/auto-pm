'use strict';
function canonical(name){
 const value=name.trim().toLowerCase().replace(/^(?:registry\.ollama\.ai|ollama\.com)\//,'').replace(/^library\//,'');
 return value.split('/').pop().includes(':')?value:value+':latest';
}
async function classifyModels(pool,runtime,items,issues=0,loaded=null){
 const references=new Map();
 function add(name,reason){
  if(typeof name!=='string'||!name.trim())return;
  const key=canonical(name);
  if(!references.has(key))references.set(key,new Set());
  references.get(key).add(reason);
 }
 for(const tag of loaded||[])add(tag,'loaded on host');
 const aliases=new Map();
 for(const artifact of runtime.localArtifacts||[]){
  add(artifact.name,'registered local artifact');
  if(!artifact.id||!artifact.revision)continue;
  const group=artifact.id+':'+artifact.revision;
  if(!aliases.has(group))aliases.set(group,new Set());
  aliases.get(group).add(canonical(artifact.name));
 }
 for(const entry of runtime.modelCapacities||[])if(entry.provider==='ollama')add(entry.model,'model capacity setting');
 if(runtime.chatKeyId==null)add(runtime.chatModel,'runtime chat');
 add(runtime.embedModel,'runtime embeddings');
 add(runtime.rag?.memoryModel,'runtime memory');
 for(const model of String(runtime.rag?.embedModels||'').split(','))add(model,'memory embeddings');
 const projects=await pool.query(`SELECT content->'settings'->'agentModels' AS agents,
  content->'settings'->'modelDefaults' AS defaults FROM pm_workspace.features`);
 for(const {agents,defaults} of projects.rows){
  for(const entry of Object.values(agents||{})){
   if(typeof entry==='string')add(entry,'agent assignment');
   else if(entry?.key_id==null)add(entry?.model,'agent assignment');
  }
  if(defaults?.chatKeyId==null)add(defaults?.chat,'project chat');
  add(defaults?.embed,'project embeddings');
 }
 const calls=await pool.query(`SELECT DISTINCT requested_model,actual_model,
  status IN ('queued','running','uncertain') AS pending FROM pm_planning.llm_calls WHERE provider='ollama'`);
 for(const row of calls.rows){
  const reason=row.pending?'pending call':'call history';
  add(row.requested_model,reason);
  add(row.actual_model,reason);
 }
 for(const names of aliases.values()){
  if(names.size<2)continue;
  const reasons=new Set([...names].flatMap(name=>[...references.get(name)]));
  for(const name of names){
   add(name,'matching artifact and revision');
   for(const reason of reasons)add(name,reason);
  }
 }
 const totals={};
 const rows=items.map(({tags,size,files,uncertain})=>{
  const evidence=new Set(tags.flatMap(tag=>[...(references.get(canonical(tag))||[])]));
  const flag=uncertain||!tags.length?'Unknown':evidence.has('pending call')||evidence.has('loaded on host')?'Active':
   [...evidence].some(r=>r!=='call history')?'Configured':evidence.size?'Historical':'Review';
  totals[flag]=(totals[flag]||0)+size;
  const reason=uncertain?"Manifest mismatch  -  "+[...evidence].join(", "):!tags.length?'Unreferenced or incomplete blobs':evidence.size?[...evidence].join(', '):'No matching assignment or call';
  return {flag,shared:tags.length>1,name:tags.map(t=>t.replace(/^registry\.ollama\.ai\/library\//,'')).join(', ')||'Other store files',
   size,files,protected:flag+'  -  '+reason+(tags.length>1?'  -  shared':'')};
 });
 return {enabled:false,items:rows,totals,issues,activityKnown:Array.isArray(loaded)};
}
module.exports={classifyModels};
