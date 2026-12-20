'use strict';
const {containsCredential}=require('./guidance-reference.cjs');
const {retrieve,modelEvidence}=require('./evidence-library.cjs');
const safe=value=>!containsCredential(value)&&!/\b(?:password|secret|api[_-]?key|token)\s*[:=]/i.test(value);
function relevant(text,question){
 const terms=new Set(question.toLowerCase().match(/[\p{L}\p{N}]{4,}/gu));
 return [...terms].some(t=>text.toLowerCase().includes(t));
}
// Supplement the already fetched inventory once per registration. Leads are
// deliberately outside the set of acceptable publication receipts.
async function collect(db,p,questions,ctx,packet){
 const topic=questions.map(q=>q.question).join(' ').slice(0,2000),leads=[];
 function add(source,text){
  if(typeof text==='string'&&text&&safe(source+' '+text)&&relevant(text,topic))leads.push({source,text:require('./grooming-context.cjs').excerpt(text,topic,320)});
 }
 const guidance=await require('./effective-guidance.cjs').loadGuidance(db,p);
 add('Project guidance',guidance?.text);
 const c=p.content,docs=c.documentation,ids=new Set(questions.map(q=>String(q.story_id)));
 add('Feature objective',c.draft?.goal||docs?.outline?.goal);
 for(const [key,versions] of Object.entries(docs?.artifacts||{})){
  const v=Array.isArray(versions)&&versions.at(-1);
  if(v&&v.version!=null&&docs.approved?.[key]===v.version)add(key+' v'+v.version,v.body);
 }
 for(const id of ids){
  const ux=c.uxDelivery?.stories?.[id];
  if(ux)add('Design #'+id,JSON.stringify([ux.reason,ux.prerequisites,ux.designReference]));
 }
 for(const job of Object.values(c.jobs||{})){
  const id=job.storyId??job.job?.work_package?.id??c.approvals?.[job.gate1]?.wp;
  if(!ids.has(String(id)))continue;
  for(const f of job.qa?.findings||[])add('Repository QA #'+id,typeof f==='string'?f:f?.message||f?.description);
 }
 const research=require('./research.cjs');
 for(const d of research.knownDecisions(docs?.outline||{},c.researchOwnerDecisions||[]))
  add('Owner decision',d.question+' '+d.answer);
 const rows=await retrieve(db,p,{topic,key:'blocker'});
 for(const row of modelEvidence(rows,{maxBytes:1400,maxExcerpts:3})){
  if(!row.valid_until||Date.parse(row.valid_until)>Date.now())add(row.evidence_id,row.excerpt);
 }
 for(const story of ctx.stories.filter(s=>relevant(s.title||'',topic)).slice(0,3))add('Story #'+story.id,story.title);
 // Existing Feature/parent ownership checks and revision-keyed Auto-RAG cache.
 const retained=await research.retainedResearch(db,p,topic);
 for(const r of retained.sources)add(r.title+' / '+r.revision,r.excerpt);
 return {leads:leads.slice(0,10),retained:await bindings(db,p,packet),coverage:retained.status};
}
async function bindings(db,p,packet){
 if(!packet?.sources?.some(s=>s.kind==='retained_source'))return [];
 const sources=await require('./source-context.cjs').available(db,p.id,require('./iam/runtime.cjs').sourceControl());
 return sources.filter(s=>!s.retiredAt&&s.context).map(s=>({sourceId:s.id,revision:s.revision,hash:s.hash}));
}
function summary(q,ctx,leads,coverage){
 const sources=ctx.evidence.filter(e=>relevant(e.text||'',q.question)).map(e=>e.title||e.id).filter(safe);
 const related=leads.filter(l=>relevant(l.text,q.question));
 return {coverage,sources:sources.slice(0,6),related:related.slice(0,4)};
}
module.exports={collect,summary,bindings};
