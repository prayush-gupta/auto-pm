'use strict';
const {hash,parse,replace,sections,render,manualFacts}=require('./page.cjs');
const EXTRACTION={prompt:'structured-sections-v1',schema:'page-facts-v1',model:'deterministic-v1'};
const conflict=message=>Object.assign(Error(message),{status:409,code:'CONTEXT_CHANGED'});
const budget=message=>Object.assign(Error(message),{status:413,code:'CONTEXT_COVERAGE_LIMIT'});
const bytes=v=>Buffer.byteLength(JSON.stringify(v));
function category(text){if(/\b(?:unresolved|question|conflict|pending|proposal)\b/i.test(text))return 4;if(/\b(?:must|shall|constraint|approved|decision|never|only|maximum|minimum)\b/i.test(text))return 2;if(/\b(?:interface|depend|API|endpoint|prerequisite)\b/i.test(text))return 3;if(/\b(?:require|expect|behavio|acceptance)\b/i.test(text))return 1;return 0;}
function extract(source){
 return sections(source).flatMap(section=>[...section.text.matchAll(/[^\n]+(?:\n(?!\n|#)[^\n]+)*/g)].map(m=>({text:m[0],category:category(m[0]),mandatory:true,state:/\bapproved\b/i.test(m[0])?'approved':/\b(?:proposed|proposal|pending)\b/i.test(m[0])?'proposed':'recorded',support:{section:section.heading,start:section.start+m.index,end:section.start+m.index+m[0].length}})));
}
function dedupe(facts){const out=new Map();for(const f of facts){const key=hash([f.text,f.state,f.category]);if(!out.has(key))out.set(key,{...f,origins:[]});out.get(key).origins.push(...(f.origins||[]));}return [...out.values()];}
function focused(facts,scope){
 const terms=new Set((String(scope).toLowerCase().match(/[a-z][a-z0-9_-]{3,}/g)||[]).filter(t=>!['story','must','shall','with','this','that','from','have','will'].includes(t)));
 const matches=f=>[...terms].some(t=>(f.text+' '+(f.support?.section||'')).toLowerCase().includes(t));
 const relevant=facts.filter(matches);
 // Thin matching is insufficient evidence, never evidence of no constraints.
 return {facts:relevant.length?facts.filter(f=>matches(f)||((f.category===2||f.category===4)&&(!f.support||/^(?:Document|.*(?:constraints|approved|architecture|decisions|scope).*)$/i.test(f.support.section)))):[],thin:!relevant.length};
}
function create({repo,outline,collectionId,documentSnapshots=new Map(),checkAccess=async()=>{},synthesize,metrics={reads:0,extractions:0,cacheHits:0,modelCalls:0}}){
 async function read(id){await checkAccess();metrics.reads++;const doc=await outline('documents.info',{id});if(doc.id!==id||doc.collectionId!==collectionId||doc.archivedAt||doc.deletedAt||!doc.updatedAt||typeof doc.text!=='string')throw Object.assign(Error('Page is outside the authorized collection or unavailable'),{status:403});return doc;}
 const boundary=()=>({collectionId,...EXTRACTION});
 async function observe(id,doc){doc??=await read(id);const p=parse(doc.text),key='page:'+id,previous=await repo.head(key);
  if(p.context===null){if(previous)await repo.invalidate(previous.id);return {doc,parsed:p,accepted:null,stale:true};}
  const contextHash=hash(p.context),sourceHash=hash(p.source);
  if(!previous||previous.contextHash!==contextHash){
   const accepted=await repo.put('page',id,{...boundary(),pageId:id,sourceHash,contextHash,context:p.context,facts:manualFacts(p.context),method:'manual',previous:previous?.id||null,sourceRevision:doc.updatedAt});await repo.set(key,accepted.id);return {doc,parsed:p,accepted,stale:false};
  }
  const stale=previous.sourceHash!==sourceHash;if(stale)await repo.invalidate(previous.id);
  return {doc,parsed:p,accepted:previous,stale};
 }
 async function propose(id){
  const observed=await observe(id),{doc,parsed}=observed,sourceHash=hash(parsed.source),cacheKey='extraction:'+hash([collectionId,id,sourceHash,EXTRACTION]);
  let extraction=await repo.head(cacheKey);
  if(!extraction){metrics.extractions++;extraction=await repo.put('extraction',id,{...boundary(),sourceHash,facts:extract(parsed.source)});await repo.set(cacheKey,extraction.id);}else metrics.cacheHits++;
  // Retain full spans in storage; generated context renders text only.
  const context=render(extraction.facts),proposal=await repo.put('proposal',id,{...boundary(),pageId:id,sourceHash,documentHash:hash(doc.text),revision:doc.updatedAt,context,contextHash:hash(context),facts:extraction.facts,extraction:extraction.id,previous:observed.accepted?.id||null});
  return {proposalId:proposal.id,pageId:id,previousContext:parsed.context,proposedContext:context,stale:observed.stale};
 }
 async function apply(proposalId){
  const p=await repo.get(proposalId);if(!p||p.kind!=='proposal'||p.collectionId!==collectionId)throw Error('Unknown refresh proposal');
  const doc=await read(p.pageId);if(doc.updatedAt!==p.revision||hash(doc.text)!==p.documentHash)throw conflict('Page changed since refresh began. Generate and review a new proposal.');
  await checkAccess();
  // revision is Outline's optimistic concurrency fence, in addition to the re-read.
  if(!Number.isSafeInteger(doc.revision))throw conflict('Outline revision fencing is unavailable; context was not written.');
  const desired=replace(doc.text,p.context),written=await outline('documents.update',{id:doc.id,text:desired,append:false,lastRevision:doc.revision});
  if(written.id!==doc.id||written.collectionId!==collectionId||!require('../planning-outline.cjs').matchesRendition(parse(written.text).context,p.context)||hash(parse(written.text).source)!==p.sourceHash)throw conflict('Outline did not confirm the reviewed context replacement.');
  const accepted=await repo.put('page',doc.id,{...boundary(),pageId:doc.id,sourceHash:p.sourceHash,contextHash:hash(parse(written.text).context),context:parse(written.text).context,facts:p.facts,method:'generated',proposal:proposalId,sourceRevision:written.updatedAt,previous:p.previous},[p.extraction]);await repo.set('page:'+doc.id,accepted.id);await repo.queue();return accepted;
 }
 async function edit(id,context,expectedHash){
  if(typeof context!=='string'||!context.trim())throw Error('Model context text is required');
  const doc=await read(id);if(hash(doc.text)!==expectedHash||!Number.isSafeInteger(doc.revision))throw conflict('Page changed; reload before saving manual context.');
  const desired=replace(doc.text,context.trim()),written=await outline('documents.update',{id,text:desired,append:false,lastRevision:doc.revision});
  if(written.id!==doc.id||written.collectionId!==collectionId||hash(parse(written.text).source)!==hash(parse(doc.text).source)||!require('../planning-outline.cjs').matchesRendition(parse(written.text).context,context.trim()))throw conflict('Manual context update did not verify');
  return (await observe(id,written)).accepted;
 }
 async function confirm(id,expectedHash){const o=await observe(id);if(!o.accepted||hash(o.doc.text)!==expectedHash)throw conflict('Page changed; reload before confirming context.');const accepted=await repo.put('page',id,{...boundary(),pageId:id,sourceHash:hash(o.parsed.source),contextHash:hash(o.parsed.context),context:o.parsed.context,facts:o.accepted.facts,method:'confirmed',previous:o.accepted.id,sourceRevision:o.doc.updatedAt});await repo.set('page:'+id,accepted.id);return accepted;}
 async function pages(ids){const result=[];for(const id of [...new Set(ids)]){const o=await observe(id);result.push({pageId:id,title:o.doc.title,context:o.parsed.context,documentHash:hash(o.doc.text),version:o.accepted?.id||null,stale:o.stale});}return result;}
 async function refresh(ids,{changedOnly=false}={}){const proposals=[];for(const id of [...new Set(ids)]){if(changedOnly){const o=await observe(id);if(o.accepted&&!o.stale)continue;}proposals.push(await propose(id));}return proposals;}
 async function acceptedPages(ids){const result=[];for(const id of [...new Set(ids)]){
  const brief=documentSnapshots.get(id);
  if(brief){const doc=await read(id),format=require('../document-snapshot.cjs');
   if(format.digest(doc.text)===brief.contentHash&&doc.updatedAt===brief.updatedAt){
    result.push(await snapshot('document-snapshot',id,{collectionId,pageId:id,sourceHash:brief.contentHash,sourceRevision:brief.updatedAt,context:format.render(brief),method:'foundation-snapshot',facts:brief.items.map(text=>({text,category:category(text),state:'recorded',mandatory:true,support:{section:'Document snapshot'}}))},[]));continue;
   }
  }
  const o=await observe(id);if(!o.accepted||o.stale)throw conflict('Page '+id+' needs accepted current Model context. Refresh it or confirm the manual context.');result.push(o.accepted);}return result;}
 async function snapshot(kind,owner,data,dependencies){const key=kind+':'+owner,identity=hash(data),prior=await repo.head(key);if(prior&&!prior.stale&&prior.identity===identity)return prior;const v=await repo.put(kind,String(owner),{...data,identity},dependencies);await repo.set(key,v.id);return v;}
 async function epic({id,scope,decisions=[],pageIds,accept=true}){
  const pages=await acceptedPages(pageIds),decision=await snapshot('decisions',id,{decisions},[]),binding=await snapshot('epic-scope',id,{scope,pageIds:[...pageIds].sort()},[]);
  const facts=dedupe([...pages.flatMap(p=>p.facts.map(f=>({...f,origins:[p.id]}))),...extract(scope).map(f=>({...f,origins:[binding.id]}))]);
  const data={scope,facts,decisions,pageVersions:pages.map(p=>p.id),decisionVersion:decision.id,scopeVersion:binding.id},deps=[...pages.map(p=>p.id),decision.id,binding.id];
  return accept?snapshot('epic',id,data,deps):repo.put('epic-synthesis',String(id),data,deps);
 }
 async function story({id,scope,answers=[],pageIds,epic:epicVersion,sharedBudget=24000,storyBudget=12000}){
  const pages=await acceptedPages(pageIds);
  if(epicVersion){const head=await repo.head('epic:'+epicVersion.owner);if(!head||head.stale||head.id!==epicVersion.id)throw conflict('Epic context needs refresh');}
  let fallback=false;
  // Select independently from pages and Epic; never derive pages from an Epic summary.
  const select=async(p,origin)=>{let selected=focused(p.facts,scope);if(selected.thin||(!p.facts.some(f=>f.support)&&!p.facts.some(f=>f.category===2)&&p.facts.length<5)){fallback=true;const doc=await read(p.pageId||p.owner),source=parse(doc.text).source;selected={facts:extract(source)};}return selected.facts.map(f=>({...f,origins:[origin]}));};
  let facts=[];for(const p of pages)facts.push(...await select(p,p.id));
  if(epicVersion){const picked=focused(epicVersion.facts,scope);facts.push(...(picked.thin?epicVersion.facts:picked.facts).map(f=>({...f,origins:[epicVersion.id]})));}
  facts=dedupe(facts);
  const decisions=epicVersion?.decisions||[],specific={scope,answers};
  if(bytes({facts,decisions})>sharedBudget&&synthesize){
   const original=facts,statements=await synthesize(facts);
   facts=statements.map(s=>({text:s.text,category:Math.max(...s.factIds.map(id=>original[Number(id.slice(1))].category)),mandatory:true,state:'synthesized',origins:[...new Set(s.factIds.flatMap(id=>original[Number(id.slice(1))].origins))]}));
  }
  const shared={facts,decisions};
  // Protected facts are never truncated or silently dropped to meet a budget.
  if(bytes(specific)>storyBudget)throw budget('Story scope and answers exceed the story input budget. Further scoped synthesis is required.');
  if(bytes(shared)>sharedBudget)throw budget('Mandatory context exceeds the shared budget. Further synthesis with constraint coverage review is required.');
  const input={purposeAndBoundaries:scope,requirementsAndAcceptance: facts.filter(f=>f.category<2).map(f=>f.text),constraintsAndDecisions:[...facts.filter(f=>f.category===2).map(f=>f.text),...decisions],interfacesAndPrerequisites:facts.filter(f=>f.category===3).map(f=>f.text),unresolvedQuestionsAndConflicts:facts.filter(f=>f.category===4).map(f=>f.text),recordedAnswers:answers};
  const binding=await snapshot('story-scope',id,{scope,answers},[]);
  return snapshot('story',id,{input,facts,pageVersions:pages.map(p=>p.id),epicVersion:epicVersion?.id||null,scopeVersion:binding.id,originalReview:fallback,budgets:{sharedBudget,storyBudget}},[...pages.map(p=>p.id),...(epicVersion?[epicVersion.id]:[]),binding.id]);
 }
 async function review(inputVersion,result,provenance={}){const stored=await repo.get(inputVersion);if(stored?.kind!=='story')throw Error('Story input version required');const current=await repo.head('story:'+stored.owner),stale=!current||current.stale||current.id!==inputVersion;const record=await repo.put('review',stored.owner,{inputVersion,result,stale,provenance},[inputVersion,...(result.agentInputVersion?[result.agentInputVersion]:[])]);await repo.set('review:'+stored.owner,record.id);if(stale)await repo.invalidate(record.id);return {...record,stale};}
 async function publishable(reviewId){const r=await repo.get(reviewId);if(r?.kind!=='review')throw Error('Review version required');const input=await repo.get(r.inputVersion);for(const version of input.pageVersions){const page=await repo.get(version);
  if(page.method==='foundation-snapshot'){
   const doc=await read(page.pageId);
   if(require('../document-snapshot.cjs').digest(doc.text)!==page.sourceHash||doc.updatedAt!==page.sourceRevision){await repo.invalidate(page.id);throw conflict('Source document changed; refresh its snapshot before publishing grooming.');}
  }else await observe(page.pageId);}
 const head=await repo.head('story:'+input.owner);if(r.stale||!head||head.stale||head.id!==r.inputVersion)throw conflict('Context changed; the retained grooming result needs re-review before publication.');return r;}
 return {read,observe,propose,apply,confirm,edit,pages,refresh,epic,story,review,publishable,metrics,decisions:(id,decisions)=>snapshot('decisions',id,{decisions},[])};
}
module.exports={create,extract,focused,dedupe,EXTRACTION};
