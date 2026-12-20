'use strict';
const {check,digest,establish}=require('./revision.cjs');
const topics=['languages','frameworks','architecture','structure','modules','database','relationships',
 'authentication','authorization','apis','integrations','shared-ui','testing','deployment','infrastructure',
 'conventions','constraints','risks','technical-debt'];
const statuses=['Confirmed','Needs Review','Unknown','Clarification Required'];
const string={type:'string'};
const properties={topic:{enum:topics,type:'string'},status:{enum:statuses,type:'string'},finding:string,
 evidence:{type:'array',items:string},question:string};
const schema={type:'object',additionalProperties:false,required:['findings'],properties:{findings:{type:'array',
 items:{type:'object',additionalProperties:false,required:Object.keys(properties),properties}}}};

// Inputs come exclusively from the caller's authorised source loaders.
async function discover({repositories,sources,runner,infer,checkpoint}){
 const evidence=[],limitations=[],pins=[];
 for(const repository of repositories){
  try{
   const result=await runner('discovery',{repository_id:repository});
   check(!result.dirty&&/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(result.commit),'Unpinned repository');
   check(Array.isArray(result.files),'Invalid repository inventory');
   pins.push({repository,commit:result.commit,inventory:digest(result.files)});
   for(const file of result.files)evidence.push({id:repository+'@'+result.commit+':'+file.path,repository,commit:result.commit,file});
   if(result.truncated)limitations.push(repository+' inventory truncated');
  }catch{limitations.push(repository+' unavailable or unpinned');}
 }
 for(const source of sources)evidence.push({id:source.id+'@'+source.revision,title:source.title,text:source.text.slice(0,2000)});
 if(!sources.length)limitations.push('No approved documentation');
 const results=[],total=Math.ceil(evidence.length/20);
 const instruction='Report existing architecture only. Cite exact batch evidence IDs for each finding. Mark inference Needs Review. Ask specific questions only for gaps. Do not speculate about latest releases or runtime verification.';
 const fingerprint=digest({pins,evidence,topics,schema,instruction});
 await checkpoint?.progress({completed:0,total,fingerprint});
 for(let i=0;i<evidence.length;i+=20){
  const batch=evidence.slice(i,i+20);
  const key=digest({fingerprint,index:i});
  const saved=await checkpoint?.get(key);
  const batchSchema=structuredClone(schema);
  batchSchema.properties.findings.items.properties.evidence.items={type:'string',enum:batch.map(e=>e.id)};
  const {findings}=saved||await infer(instruction,{batch,topics},batchSchema);
  for(const item of findings){
   check(topics.includes(item.topic)&&statuses.includes(item.status)&&item.evidence.every(id=>batch.some(e=>e.id===id)),'Invalid discovery evidence');
   if(item.finding.trim()&&item.status!=='Unknown'&&item.evidence.length)results.push(item);
  }
  if(!saved)await checkpoint?.put(key,{findings});
  await checkpoint?.progress({completed:i/20+1,total,fingerprint});
 }
 const findings=topics.map(topic=>{
  const items=results.filter(x=>x.topic===topic);
  if(!items.length)return {topic,status:'Unknown',finding:'',evidence:[],question:'What is the current approach to '+topic+'?'};
  const unique=[...new Set(items.map(x=>x.finding))];
  const status=unique.length>1||items.some(x=>x.status===statuses[3])?statuses[3]:
   items.every(x=>x.status==='Confirmed')?'Confirmed':'Needs Review';
  return {topic,status,finding:unique.join(' / '),evidence:[...new Set(items.flatMap(x=>x.evidence))],
   question:status==='Confirmed'?'':unique.length>1?'How do these observations fit together for '+topic+'?':items[0].question||'Can you confirm '+topic+'?'};
 });
 return {findings,limitations,repositories,pins,fingerprint,evidence:evidence.map(({id,repository,commit})=>({id,repository,commit}))};
}
async function assertCurrent(report,runner){
 for(const pin of report.pins||[]){
  const live=await runner('discovery',{repository_id:pin.repository});
  check(!live.dirty&&live.commit===pin.commit&&digest(live.files)===pin.inventory,
   'Repository changed since analysis. Analyse sources again before approval.');
 }
}
function discovery(state,c,ctx){
 check(!state.head&&!state.drafts.length,'Baseline already established or proposed');
 if(c.type==='discover'){
  for(const prior of state.discovery?.findings||[]){
   if(!prior.correctedBy)continue;
   const next=c.report.findings.find(f=>f.topic===prior.topic);
   const unchanged=prior.evidence.length||state.discovery.fingerprint&&state.discovery.fingerprint===c.report.fingerprint;
   if(next&&unchanged&&digest(next.evidence)===digest(prior.evidence))Object.assign(next,prior);
   else if(next){
    next.status='Clarification Required';
    next.question='Evidence changed. Does this answer still apply? '+prior.finding;
   }
  }
  state.discovery=c.report;
  return {type:c.type,report:c.report};
 }
 const report=state.discovery;
 check(report&&digest(report)===c.digest,'Stale discovery');
 if(c.type==='correct'){
  const item=report.findings.find(f=>f.topic===c.topic);
  check(item&&typeof c.answer==='string'&&c.answer.trim()&&c.answer.length<=6000,'A concise answer is required');
  Object.assign(item,{finding:c.answer,status:'Confirmed',question:'',correctedBy:ctx.actor});
  return {type:c.type,topic:c.topic,answer:c.answer};
 }
 check(c.type==='approveDiscovery'&&report.evidence.length,'Evidence required');
 const changes=report.findings.filter(f=>f.status==='Confirmed').map(f=>({key:f.topic,description:f.finding,
  reason:f.correctedBy?'Project clarification':f.evidence.join(', ')}));
 const revision=establish(state,ctx,{changes,summary:'Approved current architecture',approval:{actor:ctx.actor,at:ctx.at},evidence:report,existing:true});
 state.uncertainties=report.findings.filter(f=>f.status!=='Confirmed');
 delete state.discovery;
 return {type:c.type,revision};
}
module.exports={discover,discovery,topics,assertCurrent};
