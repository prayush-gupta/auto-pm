const {createHash}=require('node:crypto');
const {outlineClient}=require('./planning-outline.cjs');
const digest=text=>createHash('sha256').update(text).digest('hex');
const BEGIN='<!-- auto-pm:grooming:start -->',END='<!-- auto-pm:grooming:end -->';
function original(text=''){
 text=require('./grooming-mode.cjs').stripGroomingFlag(text);
 text=require('./grooming-collected.cjs').strip(require('./grooming-review.cjs').strip(text));
 const start=text.indexOf(BEGIN),end=text.indexOf(END);
 if(start>=0){if(end<start)throw Error('Incomplete grooming block');return text.slice(0,start)+text.slice(end+END.length).replace(/^\n\n/,'');}
 return text.split('\n## AI Grooming Result')[0];
}
function links(text,base){
 const found=[];
 // A Markdown target has explicit boundaries; a bare prose URL may end in
 // punctuation that is not part of an Outline document's slug.
 const rest=String(text).replace(/\[[^\]\n]*\]\(<?((?:https?:\/\/|\/doc\/)[^\s<>)]*)>?(?:\s+"[^"]*")?\)/g,(_match,url)=>{found.push(url);return ' ';});
 for(const url of rest.match(/https?:\/\/[^\s<>"()\[\]]+/g)||[])found.push(url.replace(/[.,;:!?]+$/,''));
 return [...new Set(found.map(url=>URL.canParse(url,base)?new URL(url,base).href:url))];
}
// Published clarification sections augment the frozen scope. They must still be
// supplied to task planning, but do not invalidate its original source hash.
function trackerScope(text=''){
 return original(text).replace(/\n*<!-- auto-pm:evidence-packet:[a-f0-9]{64} -->/g,'')
  .replace(/\n*<!-- auto-pm:technical-plan:[A-Za-z0-9+/=]+ -->/g,'')
  .replace(/\n*<!-- auto-pm:blockers:start -->[\s\S]*?<!-- auto-pm:blockers:end -->/g,'')
  .replace(/\n*## Recorded clarification answers\n\n(?:(?:- Question: [^\n]+\n<!-- auto-pm:clarification-answer:([a-f0-9-]+):start -->[\s\S]*?<!-- auto-pm:clarification-answer:\1:end -->)(?:\n\n|$))+/g,'').trim();
}
function excerpt(text,subject,cap=1200){
 const terms=[...new Set(subject.toLowerCase().match(/[a-z]{4,}/g)||[])];
 const blocks=text.split(/\n\s*\n/).map((text,index)=>({text,index,score:terms.reduce((n,t)=>n+(text.toLowerCase().includes(t)?1:0),0)}));
 const selected=[];let size=0;
 for(const block of blocks.sort((a,b)=>b.score-a.score||a.index-b.index)){if(size>=cap)break;const part=block.text.slice(0,cap-size);selected.push({...block,text:part});size+=part.length+2;}
 return selected.sort((a,b)=>a.index-b.index).map(x=>x.text).join('\n\n');
}
async function collect({db,workPackageId,projectId,expectedVersion,expectedType=null,purpose='story',fullEvidence=false,retainedContext,parameters={},executionSettings={},capacity,collectionId,tracker,outline,outlinePublic=require('./public-origins.cjs')().outline||undefined}){
 const owned=await require('./grooming-dependencies.cjs').membership(db,projectId,workPackageId);
 tracker??=require('./planning-v2/publication.cjs').client({featureId:owned?.featureId,projectId});
 const story=await tracker('GET','/api/v3/work_packages/'+workPackageId);
 expectedType=expectedType??(['User Story','Task'].includes(story._links?.type?.title)?story._links.type.title:'User Story');
 const groomable=['User Story','Task'].includes(expectedType);
 const project=Number(story._links?.project?.href?.split('/').pop());
 if(!['User Story','Task','Epic'].includes(expectedType)||story.id!==workPackageId||project!==projectId||story._links?.type?.title?.toLowerCase()!==expectedType.toLowerCase()||(expectedVersion!==undefined&&story.lockVersion!==expectedVersion))throw Error(expectedType+' identity or revision changed');
 const versionedContext=expectedType!=='Task'&&purpose==='story'&&require('./context-pipeline/bridge.cjs').enabled({story});
 if(!versionedContext&&purpose==='story'&&groomable&&['Idea','Clarified','Grooming'].includes(story._links.status?.title)&&require('./regrooming.cjs').hasDraft(story))return require('./regrooming.cjs').collect({story,tracker});
 const firstPass=purpose==='story'&&groomable;
 const collectedEvidence=firstPass?require('./grooming-collected.cjs').read(story):null;
 if(collectedEvidence?.packetId&&retainedContext){
  const retained=await require('./grooming-packet.cjs').read(collectedEvidence.packetId);
  if(retained?.manifest.storyId===story.id&&retained.manifest.project===story._links.project.href)
   collectedEvidence.sources=retained.manifest.sources;
  await retainedContext.assertActive?.(collectedEvidence.sources);
 }
 const configured=require('./public/execution-settings.js')[firstPass?'firstPass':'expand'](require('./runtime.cjs').current().executionSettings,executionSettings.executionSettings);
 const tuning=capacity?require('./profile-capacity.cjs').materialize(configured,capacity):configured;
 const includeEpic=!firstPass||tuning.groomingIncludeEpicContext===true;
 const parentReference=groomable?story._links?.parent?.href:null;
 const parentPath=includeEpic?parentReference:null;
 if(parentPath&&owned&&!owned.has(Number(parentPath.split('/').pop())))throw Error('Parent work package is outside this Feature.');
 const epic=parentPath?await tracker('GET',parentPath):null;
 if(epic&&(epic._links?.project?.href!==story._links.project.href||!(['Epic',...(expectedType==='Task'?['User Story']:[])].includes(epic._links?.type?.title))))throw Error('Parent Epic binding mismatch');
 const description=original(story.description?.raw),parentDescription=require('./context-pipeline/epic.cjs').scope(original(epic?.description?.raw));
 const packetId=versionedContext||(purpose==='story'&&groomable)?null:(story.description?.raw||'').match(/<!-- auto-pm:evidence-packet:([a-f0-9]{64}) -->/)?.[1];
 const packet=packetId?await require('./grooming-packet.cjs').read(packetId):null;
 if(packetId&&(!packet||packet.manifest.packetId!==packetId||packet.manifest.storyId!==story.id||packet.manifest.project!==story._links.project.href))throw Error('Retained grooming packet is unavailable or ownership changed');
 const storyLinks=new Set(links(description,outlinePublic)),epicLinks=new Set(links(parentDescription,outlinePublic));
 const pending=collectedEvidence?[]:packet&&purpose==='tasks'?[]:packet?packet.manifest.sources.filter(s=>s.url&&!['published_blocker_answer','tracker_scope','inherited_tracker_scope','inherited_approved_answer','retained_source'].includes(s.kind)).map(s=>s.url):links(description+'\n'+parentDescription,outlinePublic),seen=new Set(),sources=[],issues=[];
 const numeric=(value,fallback)=>value==='auto'?Number.MAX_SAFE_INTEGER:value??fallback;
 const sourceLimit=(firstPass||tuning.profile)?numeric(tuning.groomingSourceLimit,20):20;
 const excerptLimit=(firstPass||tuning.profile)?numeric(tuning.groomingExcerptChars,1200):1200;
 const excerptBudget=(firstPass||tuning.profile)?numeric(tuning.groomingSourceBudget,8000):8000;
 const readOutline=pending.length?(outline||outlineClient({featureId:owned?.featureId,projectId})):null;
 while(pending.length&&seen.size<sourceLimit){
  const url=pending.shift();if(seen.has(url))continue;seen.add(url);
  const address=URL.canParse(url)?new URL(url):null;
  if(!outlinePublic||!address||address.origin!==new URL(outlinePublic).origin||!address.pathname.startsWith('/doc/')||address.username||address.password){issues.push('Unretrieved source (unsupported location): '+url);continue;}
  try{
   if(collectionId===null)throw Error('No Outline collection is bound to this project');
   const slug=address.pathname.split('/').pop(),id=/^[a-f0-9-]{36}$/i.test(slug)?slug:slug.match(/(?:^|-)([A-Za-z0-9]{10})$/)?.[1]||slug;
   const doc=await readOutline('documents.info',{id});
   if(collectionId!==undefined&&(doc?.collectionId!==collectionId||doc.archivedAt||doc.deletedAt))throw Error('Linked evidence is outside the authorized project collection');
   if(typeof doc.text!=='string'||!doc.updatedAt)throw Error('Missing source text or revision');
   const text=doc.text;
   if(/<!-- auto-pm:evidence-archive:|^Auto-PM source manifest:/m.test(text))continue;
   sources.push({...(require('./context-pipeline/bridge.cjs').enabled({story})?{context_document:doc}:{}),id:'S'+(sources.length+1),...(epicLinks.has(url)&&!storyLinks.has(url)?{origin:'epic'}:{}),document_id:doc.id||id,url,title:doc.title,revision:doc.updatedAt,hash:digest(doc.text),excerpt:fullEvidence?text:excerpt(text,story.subject,excerptLimit),truncated:!fullEvidence&&doc.text.length>excerptLimit});
   // Project-wide evidence registers contain references for other Epics too.
   // Read the attached pages; do not expand them into the entire project corpus.
  }catch(error){issues.push('Unable to read '+url+': '+error.message);}
 }
 if(pending.length)issues.push('Source traversal limit reached; additional linked context requires review.');
 // Share the existing bounded prompt budget across linked pages. Each shortened
 // excerpt remains explicitly marked; full documents are never claimed as read.
 const sourceBudget=Math.floor(excerptBudget/Math.max(1,sources.length));
 const priority=[];
 const minimum=Math.min(80,sourceBudget),extra=priority.length?Math.floor((excerptBudget-minimum*sources.length)/priority.length):0;
 for(const source of sources){const budget=priority.length?minimum+(priority.includes(source)?extra:0):sourceBudget;if(!fullEvidence&&source.excerpt.length>budget){source.excerpt=source.excerpt.slice(0,budget);source.truncated=true;}}

 if(retainedContext&&firstPass&&!packet&&!collectedEvidence){
  const passages=await retainedContext({subject:story.subject,description});
  for(const passage of passages)sources.push({...passage,id:'S'+(sources.length+1)});
 }
 if(collectedEvidence)sources.push(...collectedEvidence.sources.map(source=>({...source,excerpt:'',truncated:false})));
 if(fullEvidence&&firstPass&&!packet&&!collectedEvidence){
  const base=require('./public-origins.cjs')().openproject;
  if(base)for(const row of [story,...(epic?[epic]:[])]){const raw=original(row.description?.raw);sources.push({id:'S'+(sources.length+1),kind:'tracker_scope',work_package_id:row.id,url:new URL('/work_packages/'+row.id,base).href,title:row.subject,revision:String(row.lockVersion),hash:digest(raw.trim()),excerpt:raw,truncated:false});}
 }
 const fields=story._links.schema?await require('./grooming-fields.cjs').metadata(tracker,story):null;
 if(Object.keys(parameters).some(k=>!['priority','story_points','category'].includes(k)))throw Error('Unsupported grooming field parameter');
 if(Object.keys(parameters).length&&groomable)require('./grooming-fields.cjs').resolveFields({priority:parameters.priority??fields?.current.priority,story_points:parameters.story_points===undefined?fields?.current.story_points:parameters.story_points,category:parameters.category},fields);
 let dependencyCandidates=fields&&groomable?await require('./grooming-dependencies.cjs').candidates(tracker,projectId):[];
 if(fields&&groomable){
  const relations=await require('./grooming-dependencies.cjs').collection(tracker,'/api/v3/work_packages/'+workPackageId+'/relations');
  const downstream=new Set(relations.flatMap(r=>r.type==='blocks'&&Number(r._links?.from?.href?.split('/').pop())===workPackageId?[Number(r._links?.to?.href?.split('/').pop())]:r.type==='blocked'&&Number(r._links?.to?.href?.split('/').pop())===workPackageId?[Number(r._links?.from?.href?.split('/').pop())]:[]));
  dependencyCandidates=dependencyCandidates.filter(s=>(!owned||owned.has(s.id))&&!downstream.has(s.id));
 }
 if(packet){
  for(const saved of packet.manifest.sources){
   if(['published_blocker_answer','inherited_tracker_scope','inherited_approved_answer','retained_source'].includes(saved.kind))continue;
   if(saved.kind==='tracker_scope'){const current=Number(saved.work_package_id)===story.id?story:epic;if(!current||![original(current.description?.raw).replace(/\n*<!-- auto-pm:evidence-packet:[a-f0-9]{64} -->/g,'').trim(),trackerScope(current.description?.raw)].some(scope=>digest(scope)===saved.hash))throw Error('Tracker scope changed since grooming: '+saved.id);continue;}
   if(purpose==='tasks')continue;
   const current=sources.find(s=>s.url===saved.url);if(!current||current.revision!==saved.revision||current.hash!==saved.hash)throw Error('Source changed since grooming: '+saved.id);
  }
  sources.splice(0,sources.length,...packet.manifest.sources.map(source=>({...source,excerpt:packet.description.split(/\n\s*\n/).filter(n=>n.includes('['+source.id+']')).join('\n'),truncated:false,kind:source.kind||'saved_evidence'})));
 }
 const savedEvidence=!packet&&purpose==='tasks'&&(story.description?.raw||'').includes('<!-- auto-pm:evidence:start -->');
 if(savedEvidence){
  const saved=story.description.raw;
  const catalogue=[...saved.matchAll(/^- \[(S\d+): ([^\n]+?)\]\((https?:\/\/[^\n)]+)\)([^\n]*)/gm)].map(m=>({id:m[1],title:m[2],url:m[3],revision:m[4].match(/revision (.+)/)?.[1]?.trim()}));
  const frozen=[];
  for(const entry of catalogue){
   if(frozen.some(s=>s.id===entry.id))continue;
   const current=sources.find(s=>s.url===entry.url);
   // Published answers are frozen into the saved story by the independent
   // approval/publication flow. Their revision is an answer version, not an
   // Outline document timestamp. Never reinterpret it as a changed source.
   if(/^Published answer: /.test(entry.title)){
    frozen.push({...entry,hash:digest(JSON.stringify(entry)),kind:'saved_published_answer',excerpt:'',truncated:true,evidence_location:'story.description'});continue;
   }
   if(!current||!saved.includes(current.url+' (revision '+current.revision+', hash '+current.hash+')'))throw Error('Source changed since grooming; refresh the story evidence before technical task planning: '+entry.id);
   frozen.push({...current,id:entry.id,excerpt:'',truncated:true,evidence_location:'story.description'});
  }
  for(const source of sources)if(!catalogue.some(s=>s.url===source.url))issues.push('Additional source is absent from the saved grooming evidence; refresh grooming before planning tasks: '+source.url);
  sources.splice(0,sources.length,...frozen);
 }
 const saveCollectedEvidence=async(value,raw)=>{
  const after=await tracker('PATCH','/api/v3/work_packages/'+story.id,{lockVersion:story.lockVersion,description:{raw}});
  if(after.id!==story.id||after._links?.project?.href!==story._links.project.href||after.description?.raw!==raw||!Number.isInteger(after.lockVersion)||after.lockVersion<=story.lockVersion)throw Error('Collected evidence save could not be confirmed');
  Object.assign(story,after);
 };
 const checkCollectedCurrent=async()=>{await retainedContext?.assertActive?.(sources);const current=await tracker('GET','/api/v3/work_packages/'+story.id);if(current.lockVersion!==story.lockVersion||current._links?.project?.href!==story._links.project.href)throw Object.assign(Error('Story changed during grooming'),{status:409});};
 return {collectedEvidence,saveCollectedEvidence,checkCollectedCurrent,executionSettings:tuning,work_package_id:story.id,subject:story.subject,description:packet?packet.description:savedEvidence?story.description.raw:description,type:story._links.type.title,project:story._links.project.title,lock_version:story.lockVersion,epic:epic?{id:epic.id,subject:epic.subject,description:savedEvidence?'':parentDescription,lockVersion:epic.lockVersion,siblingStories:(epic._links.children||[]).filter(s=>s.href!==story._links.self?.href&&s.href!=='/api/v3/work_packages/'+story.id).map(s=>({id:Number(s.href.split('/').pop()),title:s.title}))}:parentReference?{id:Number(parentReference.split('/').pop())}:null,sources,issues,fields,parameters,...(packet?{evidence_packet_id:packetId,publication_description:original(story.description?.raw),inheritedApprovedAnswers:packet.inheritedApprovedAnswers||[]}:{}),execution:groomable?{branchPattern:'pm/<work-package-id>/<approved-story-revision>',owner:'Existing Gate 1 and Runner supervise branch creation, commit, review and merge; no new branching policy is needed.'}:null,dependencyCandidates:dependencyCandidates.filter(w=>w.id!==story.id),story};
}
function render(block,description){return BEGIN+'\n'+block+'\n'+END+'\n\n'+original(description);}
module.exports={collect,original,links,excerpt,render,digest,trackerScope};
