'use strict';
const {hash}=require('./services.cjs');
const {eligibility}=require('./evidence-library.cjs');
const {containsCredential}=require('./guidance-reference.cjs');
function managedEvidence(run,data,excluded){
 const journal=run.journal;
 const findings=[],claims=[],unavailable=[];
 for(const part of data.parts||[]){
  if(!part.text||containsCredential(part.text))continue;
  const bytes=Buffer.from(part.text);
  for(const {url:link,start_index:start,end_index:end} of part.citations){
   if(!Number.isInteger(start)||!Number.isInteger(end)||start<0||end<=start||end>bytes.length){
    unavailable.push('Missing citation offsets');continue;
   }
   const excerpt=bytes.subarray(start,end).toString().trim();
   if(!excerpt||excerpt.includes('\ufffd')||excerpt.length>4000)continue;
   let url;
   try{url=new URL(link);}catch{continue;}
   if(url.protocol!=='https:'||url.username||url.password||containsCredential(link)||link.length>1500||
    excluded.some(d=>url.hostname===d||url.hostname.endsWith('.'+d)))continue;
   url.hash='';
   if(journal.evidence.length>=30||journal.evidence.some(r=>r.url===url.href&&r.excerpt===excerpt))continue;
   const row={evidence_id:'EV-'+String(journal.evidence.length+1).padStart(3,'0'),url:url.href,title:url.hostname,
    snippet:excerpt,excerpt,excerpt_hash:hash(excerpt),retrieved_at:new Date().toISOString(),purpose:'other',
    providers:[run.provider],kind:'managed_summary',confidence:'low',artifact_key:'chat/'+run.id};
   findings.push(row);journal.evidence.push(row);
   const prior=claims.find(c=>c.text===excerpt);
   if(prior)prior.ids.push(row.evidence_id);
   else claims.push({text:excerpt,ids:[row.evidence_id]});
  }
 }
 return {findings,claims,notes:claims.length?claims.length+' attributed passages.':'No verifiable URL annotations. Review provider output.',unavailable};
}
function assess(run){
 const rows=run.journal.evidence.filter(r=>!eligibility(r));
 const seen=new Set(),hosts=new Set(),facts=[],gaps=[];
 for(const step of run.steps.flatMap(s=>s.claims?.length?s.claims.map(c=>({notes:c.text,ids:c.ids})):[s])){
  const references=rows.filter(r=>step.ids.includes(r.evidence_id));
  const unknown=(step.notes.match(/\bEV-\d+\b/g)||[]).some(id=>!step.ids.includes(id));
  if(containsCredential(step.notes)||!references.length||unknown||step.unavailable?.includes('Evidence synthesis')){
   gaps.push(step.query);continue;
  }
  const key=step.notes.toLowerCase().replace(/\[EV-\d+\]|\W/g,'');
  if(seen.has(key))continue;
  seen.add(key);
  for(const r of references){
   hosts.add(new URL(r.url).hostname);
   const terms=run.objective.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu)||[];
   const text=(r.title+' '+r.excerpt).toLowerCase();
   const matches=terms.filter(term=>text.includes(term)).length;
   r.relevance=terms.length?Math.round(100*matches/terms.length):null;
   r.recency=Date.now()-Date.parse(r.retrieved_at)>30*86400000?'refresh recommended':'recently retrieved';
   if(r.relevance===0)gaps.push('Verify relevance of '+r.evidence_id);
  }
  facts.push({text:step.notes,ids:references.map(r=>r.evidence_id)});
 }
 const polarity=new Map();
 let disagreement=false;
 for(const fact of facts){
  const key=fact.text.toLowerCase().replace(/\b(?:not|never|no)\b|\d+(?:\.\d+)?|\W/g,'');
  if(key.length>12&&polarity.has(key)&&polarity.get(key)!==fact.text)disagreement=true;
  polarity.set(key,fact.text);
 }
 const conflicting=disagreement||facts.some(f=>/\b(conflict\w*|contradict\w*|disagree\w*|disputed)\b/i.test(f.text));
 if(hosts.size<2)gaps.push('Independent corroboration');
 if(conflicting)gaps.push('Resolve conflicting claims with dated primary sources');
 return {facts,gaps,conflicting,hosts:hosts.size};
}
function report(run,analysis={}){
 const {facts,gaps,conflicting}=assess(run);
 const rows=run.journal.evidence.filter(r=>facts.some(f=>f.ids.includes(r.evidence_id)));
 const cite=f=>f.text+' '+f.ids.map(id=>'['+id+']').join(' ');
 const valid=f=>f&&typeof f.text==='string'&&f.text.length<=1500&&!containsCredential(f.text)&&
  Array.isArray(f.ids)&&f.ids.length&&f.ids.every(id=>rows.some(r=>r.evidence_id===id))&&
  (f.text.match(/EV-\d+/g)||[]).every(id=>f.ids.includes(id));
 const section=(key,fallback)=>valid(analysis[key])?cite(analysis[key]):fallback;
 const conflict=Boolean(conflicting||valid(analysis.conflict));
 const lines=['Executive summary',section('summary',facts.length?cite(facts[0]):'Insufficient supported evidence.'),
  'Key findings',...facts.map(cite),'Supporting evidence',...rows.map(r=>r.evidence_id+' / '+r.kind+' / '+r.confidence+' confidence / '+(r.relevance==null?'unranked':r.relevance+'% topic term overlap')+' / '+r.recency+' '+r.retrieved_at),
  'Alternatives and comparisons',section('alternatives','No substantiated comparison.'),
  'Conflicting information',section('conflict',conflicting?'Review disagreement in the findings.':'No confirmed conflict identified.'),
  'Risks and limitations',section('risks','Check source dates and applicability. Snippets and generated summaries require verification.'),
  'Recommendations',section('recommendation','Verify original publications before deciding.'),
  'Outstanding questions',...gaps.length?gaps:['Confirm relevance to the intended scope.'],
  'Bibliography',...rows.map(r=>r.evidence_id+' '+r.url)];
 return {text:lines.join('\n\n'),ids:rows.map(r=>r.evidence_id),conflict,gaps,revision:run.reports.length+1};
}
function promote(p,run){
 const journal=p.content.researchJournal??={evidence:[],cache:{},calls:{}};
 const last=run.reports.at(-1),mapping={};
 for(const id of last.ids){
  const row=run.journal.evidence.find(r=>r.evidence_id===id);
  if(eligibility(row))throw Error('Evidence unavailable');
  const evidence_id='EV-'+String(journal.evidence.length+1).padStart(3,'0');
  mapping[id]=evidence_id;
  journal.evidence.push({...row,evidence_id,investigation:run.id,reportRevision:last.revision,originalEvidenceId:id});
 }
 last.mapping=mapping;
 last.approvedText=last.text.replace(/\bEV-\d+\b/g,id=>mapping[id]||'unverified')+(last.decision?'\n\nHuman decision\n'+last.decision:'');
}
function approvedUpload(feature,owner,body){
 const run=feature.content.investigations?.find(item=>item.id===body.investigation);
 const revision=run?.reports?.at(-1);
 const scope=owner.isProject?feature.parent_project_id:feature.id;
 if(owner.id!==scope||!revision?.approved||revision.revision!==body.revision||
   Object.values(revision.mapping).some(id=>eligibility(feature.content.researchJournal.evidence.find(row=>row.evidence_id===id))))
  throw Error('Review the current approved report and source availability.');
 const title='Research '+run.id+' revision '+revision.revision;
 return {name:'research-'+run.id+'-'+revision.revision+'.txt',context:true,
   content:Buffer.from(title+'\n'+revision.approvedText).toString('base64')};
}
module.exports={approvedUpload,assess,managedEvidence,report,promote};
