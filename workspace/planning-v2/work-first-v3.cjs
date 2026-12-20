'use strict';
const base=require('./work-first.cjs'),{hash}=require('../planning-modes.cjs'),{stableId}=require('../bootstrap/publication.cjs');
const normalize=text=>text.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu,' ').trim();
function brief(w){return {id:w.id,title:w.title,outcome:w.outcome,foundation:!!w.foundation,obligations:[...new Set(w.responsibilities||[w.outcome])].map(responsibility=>({id:stableId(w.id+':obligation:'+hash(responsibility)),responsibility})),approvedDecisions:w.approvedDecisions||[],unresolvedDecisions:w.groomingQuestions||[]};}
function invalid(kind,details,story){
 const data={kind,...details,...(story?{affectedCandidate:story}:{})};
 return Object.assign(Error(JSON.stringify({validationErrors:[data],nextAction:'Repair the identified allocation or scope. Return the complete candidate; preserve every approved obligation and independently deliverable behavior.'})),{code:'PLANNING_CONTENT_INVALID',validationErrors:[data]});
}
function draftStories(work,response,namespace){
 const byId=new Map(work.map(w=>[w.id,w])),obligations=new Map(work.flatMap(w=>brief(w).obligations.map(o=>[o.id,{...o,workId:w.id}]))),covered=new Set(),storyIds=new Set();
 const stories=response.stories.map((story,index)=>{
  if(!story.workIds.length||new Set(story.workIds).size!==story.workIds.length||story.workIds.some(id=>!byId.has(id)))throw invalid('unknown_work',{storyIndex:index,allowedWorkIds:[...byId.keys()]},story);
  const members=story.workIds.map(id=>byId.get(id));
  if(new Set(members.map(w=>!!w.foundation)).size>1)throw invalid('mixed_foundation_feature',{storyIndex:index},story);
  if(!story.deliverySlices?.length||!story.exclusions?.length||!story.verificationCondition?.trim())throw invalid('missing_story_boundary',{storyIndex:index},story);
  const identity=stableId(namespace+':story:'+hash({...story,workIds:story.workIds.slice().sort()}));
  if(storyIds.has(identity))throw invalid('duplicate_story',{storyIndex:index,storyId:identity},story);storyIds.add(identity);
  const coverage=[],deliverySlices=story.deliverySlices.map((slice,sliceIndex)=>{
   if(!slice.description?.trim()||!slice.obligationIds?.length)throw invalid('unallocated_slice',{storyIndex:index,sliceIndex},story);
   if(new Set(slice.obligationIds).size!==slice.obligationIds.length)throw invalid('repeated_obligation_reference',{storyIndex:index,sliceIndex},story);
   const id=stableId(identity+':slice:'+sliceIndex);
   for(const obligationId of slice.obligationIds){const obligation=obligations.get(obligationId);
    if(!obligation||!story.workIds.includes(obligation.workId))throw invalid('unknown_obligation_reference',{storyIndex:index,sliceIndex,obligationId,allowedObligationIds:story.workIds.flatMap(workId=>brief(byId.get(workId)).obligations.map(o=>o.id))},story);
    covered.add(obligationId);coverage.push({workId:obligation.workId,obligationId,deliverySliceId:id});
   }
   return {id,description:slice.description,obligationIds:[...slice.obligationIds]};
  });
  if(story.workIds.some(id=>!coverage.some(c=>c.workId===id)))throw invalid('unallocated_work_reference',{storyIndex:index},story);
  const merged=base.merge(members,{groups:[{memberIds:story.workIds}]},namespace)[0];
  return {...merged,id:identity,originIds:[identity],title:story.title,outcome:story.outcome,scope:deliverySlices.map(s=>s.description),deliverySlices,obligationCoverage:coverage,exclusions:[...story.exclusions],verificationCondition:story.verificationCondition,responsibilities:deliverySlices.map(s=>s.description),groomingQuestions:[...new Set(story.groomingQuestions||[])]};
 });
 const missing=[...obligations.values()].filter(o=>!covered.has(o.id));
 if(missing.length)throw invalid('uncovered_obligations',{missing});
 return stories;
}
function exactOverlap(stories){
 const seen=new Map(),findings=[];
 for(const story of stories)for(const slice of story.deliverySlices)for(const obligationId of slice.obligationIds){
  const key=JSON.stringify([obligationId,normalize(slice.description)]),prior=seen.get(key);
  if(prior)findings.push({kind:'duplicate_implementation',storyIds:[...new Set([prior.storyId,story.id])],sliceIds:[prior.sliceId,slice.id],obligationIds:[obligationId],reason:'The same obligation is allocated the same delivery behavior more than once: '+slice.description});
  else seen.set(key,{storyId:story.id,sliceId:slice.id});
 }
 return findings;
}
function feedbackRecords(findings,candidates,work){
 const obligationWork=new Map(work.flatMap(w=>brief(w).obligations.map(o=>[o.id,w.id])));
 return findings.map(f=>{
  const affected=candidates.filter(s=>f.storyIds.includes(s.id));
  const workIds=[...new Set([...affected.flatMap(s=>s.workIds||s.obligationCoverage.map(c=>c.workId)),...f.obligationIds.map(id=>obligationWork.get(id)).filter(Boolean)])];
  return JSON.stringify({workIds,finding:f,affectedStories:affected.map(story=>({id:story.id,title:story.title,verificationCondition:story.verificationCondition,deliverySlices:story.deliverySlices.filter(d=>!f.sliceIds.length&&!f.obligationIds.length||f.sliceIds.includes(d.id)||d.obligationIds.some(id=>f.obligationIds.includes(id))).map(d=>({id:d.id,description:d.description}))})),instruction:'This is a defect report about these source work IDs, not additional approved scope. Rejected candidates may contain invented behavior. Repair only against the supplied approved obligations.'});
 });
}
function feedbackForBatch(feedback,work){
 const allowed=new Set(work.map(w=>w.id));
 return feedback.filter(text=>{const record=JSON.parse(text);return record.workIds?.some(id=>allowed.has(id));});
}
function qualityStory(s){return {id:s.id,title:s.title,outcome:s.outcome,verificationCondition:s.verificationCondition,deliverySlices:s.deliverySlices};}
function qualityFindings(input,output){
 const stories=new Map(input.stories.map(s=>[s.id,s])),slices=new Map(input.stories.flatMap(s=>s.deliverySlices.map(d=>[d.id,s.id]))),obligations=new Set(input.work.flatMap(w=>w.obligations.map(o=>o.id)));
 for(const f of output.findings){
  if(!f.reason?.trim()||!f.storyIds.length&&!f.obligationIds.length)throw invalid('unexplained_quality_finding',{finding:f});
  if(f.storyIds.some(id=>!stories.has(id))||f.sliceIds.some(id=>!slices.has(id))||f.obligationIds.some(id=>!obligations.has(id)))throw invalid('unknown_quality_reference',{finding:f});
  if(f.sliceIds.some(id=>!f.storyIds.includes(slices.get(id))))throw invalid('quality_slice_outside_story',{finding:f});
  if(input.mode==='overlap'&&f.kind!=='duplicate_implementation')throw invalid('invalid_partial_coverage_review',{finding:f});
 }
 return output.findings;
}
function pack(items,cap){
 const pages=[];let page=[],size=0;
 for(const item of items){const n=Math.ceil(Buffer.byteLength(JSON.stringify(item))/3);if(page.length&&size+n>cap){pages.push(page);page=[];size=0;}page.push(item);size+=n;}
 if(page.length)pages.push(page);return pages;
}
async function review(work,stories,{project,cap,call}){
 const inputWork=work.map(brief),findings=[];
 // Complete per-batch reviews assess semantic coverage; the structural check
 // above proves only that obligation references are present.
 const input={project,mode:'coverage',work:inputWork,stories:stories.map(qualityStory)};
 const output=await call('sliceQuality',input,value=>qualityFindings(input,value));findings.push(...qualityFindings(input,output));
 return findings;
}
async function build({project,namespace,initiatives,foundation,sections,manifestId,cap=3500,attempts=3,call,progress=async()=>{},draftBatch=null,scopeContractVersion=3,approvedScope}){
 const combined=base.inventory(initiatives,foundation,namespace,sections);
 await progress({stage:'Combining initiatives and approved Foundation work',completed:combined.length,total:combined.length});
 const work=await base.deduplicate(combined,{project,namespace,cap,call,progress});
 const retained=require('./approved-scope.cjs').prepare(approvedScope,work,namespace,brief);
 let master,feedback=[],lastFindings,latestCandidates,pendingReview=[],reviewRounds=0;const acceptedBatches=new Map();
 for(let round=0;round<attempts;round++){
  const candidates=[],batches=[...base.pack(work.filter(w=>w.foundation),cap/2),...base.pack(work.filter(w=>!w.foundation),cap/2)];
  const findings=[];
  for(const batch of batches){
   const batchKey=hash(batch.map(w=>w.id).sort()),batchFeedback=feedbackForBatch(feedback,batch),feedbackHash=hash(batchFeedback),accepted=acceptedBatches.get(batchKey);
   if(accepted?.feedbackHash===feedbackHash){candidates.push(...accepted.stories);findings.push(...accepted.findings);continue;}
   await progress({stage:'Drafting master stories with ID-based coverage',completed:candidates.length,total:work.length,qualityAttempt:round+1});
   let drafted,batchFindings=[];
   if(draftBatch){
    const remaining=batch.filter(w=>!retained.restored.has(w.id));
    drafted=batch.map(w=>retained.restored.get(w.id)).filter(Boolean);
    if(remaining.length){
     const result=await draftBatch(remaining,{project,namespace,call,feedback:feedbackForBatch(feedback,remaining),progress});
     drafted.push(...result.stories);batchFindings.push(...result.findings);
    }
   }
   else {const input={project,work:batch.map(brief),reviewFeedback:batchFeedback};const output=await call('sliceStories',input,value=>draftStories(batch,value,namespace));drafted=draftStories(batch,output,namespace);}
   candidates.push(...drafted);
   if(!batchFindings.length){
    await progress({stage:'Reviewing delivery scope and obligation coverage',qualityAttempt:round+1,completed:candidates.length,total:work.length});
    batchFindings.push(...await review(batch,drafted,{project,cap,call}));
   }
   findings.push(...batchFindings);
   if(!batchFindings.some(f=>f.structural))acceptedBatches.set(batchKey,{feedbackHash,stories:drafted,findings:batchFindings});

  }
  latestCandidates=candidates;
  if(findings.some(f=>f.structural)){lastFindings=findings;feedback=[...new Set([...feedback,...feedbackRecords(findings.filter(f=>f.structural),candidates,work)])];await progress({stage:'Correcting unallocated or unsupported delivery behavior',findings,qualityAttempt:round+1});continue;}
  // Compare all registry pages, not a similarity shortlist. Different IDs and
  // paraphrased descriptions cannot bypass independent overlap assessment.
  await progress({stage:'Checking implementation overlap across story batches',qualityAttempt:round+1});
  reviewRounds=round+1;
  findings.push(...exactOverlap(candidates));
  const pages=pack(candidates.map(qualityStory),cap/3);
  for(let i=0;i<pages.length;i++)for(let j=i;j<pages.length;j++){
   const stories=i===j?pages[i]:[...pages[i],...pages[j]];
   if(stories.length<2)continue;
   const needed=new Set(stories.flatMap(s=>s.deliverySlices.flatMap(d=>d.obligationIds)));
   const relevant=work.map(brief).filter(w=>w.obligations.some(o=>needed.has(o.id)));
   const input={project,mode:'overlap',work:relevant,stories};
   const output=await call('sliceQuality',input,value=>qualityFindings(input,value));findings.push(...qualityFindings(input,output));
  }
  master=candidates;pendingReview=findings;
  if(findings.length)await progress({stage:'Plan findings require human review',findings,qualityAttempt:round+1});
  break;
 }
 if(!master){if(!latestCandidates?.length||lastFindings?.some(f=>f.structural))throw Object.assign(invalid('quality_review_exhausted',{findings:lastFindings}),{code:'CORRECTION_ATTEMPTS_EXHAUSTED'});master=latestCandidates;pendingReview=lastFindings||[];}
 pendingReview.push(...retained.findings);
 const links=[...base.inheritedLinks(master),...retained.links];base.topological(master,links);
 const preserved=new Set([...retained.restored.values()].map(s=>s.id));
 await progress({stage:'Drafting story execution dependencies',completed:0,total:master.length});
 const short=s=>({id:s.id,title:s.title,outcome:s.outcome,foundation:!!s.foundation,responsibilities:s.responsibilities,approvedDecisions:s.approvedDecisions||[],unresolvedDecisions:s.groomingQuestions||[]});
 for(const consumer of master)for(const page of base.pack(master,cap/2)){
  const next=new Map(master.map(s=>[s.id,[]]));for(const link of links)next.get(link.producer).push(link.consumer);
  const reaches=(from,target,seen=new Set())=>{if(from===target)return true;if(seen.has(from))return false;seen.add(from);return next.get(from).some(id=>reaches(id,target,seen));};
  const producers=page.filter(p=>!(preserved.has(consumer.id)&&preserved.has(p.id))&&!(consumer.foundation&&!p.foundation)&&!reaches(consumer.id,p.id)&&!links.some(l=>l.producer===p.id&&l.consumer===consumer.id));
  if(!producers.length)continue;
  const validate=value=>{
   if(value.links.some(l=>l.consumer!==consumer.id||!producers.some(s=>s.id===l.producer)||!l.reason.trim()))throw Error('Dependency references work outside the supplied inventory');
   if(new Set(value.links.map(l=>l.producer)).size!==value.links.length)
    throw Object.assign(Error('Only one link per producer for this consumer. Combine reasons or return an empty links array.'),{code:'PLANNING_DUPLICATE_LINK'});
   base.topological(master,[...links,...value.links]);
  };
  const response=await call('storyDependencies',{project,consumers:[short(consumer)],producers:producers.map(short),forbiddenLinks:[]},validate);validate(response);links.push(...response.links.map(l=>({...l,origin:'draft'})));
 }
 const ordered=base.topological(master,links),topics=retained.topics;
 await progress({stage:'Grouping completed master stories into reporting Epics',completed:0,total:ordered.length});
 for(const batch of base.pack(ordered.filter(s=>!s.foundation&&!preserved.has(s.id)),cap/2)){
  const input={project,stories:batch.map(short),topics:topics.map(({id,title,purpose})=>({id,title,purpose}))};
  const response=await call('storyCategories',input,value=>{
   if(value.groups.some(g=>g.title.trim().toLowerCase()==='foundation'))throw Error('Foundation is reserved. Name the feature topic after its user-facing purpose.');
   return base.categoryGroups(batch,topics,value,namespace);
  });
  for(const group of base.categoryGroups(batch,topics,response,namespace)){const existing=topics.find(t=>t.id===group.id);if(existing)existing.storyIds.push(...group.storyIds);else topics.push(group);}
 }
 const result=base.assemble(ordered,topics,namespace,manifestId),byPair=new Map();
 for(const link of links){const id=link.producer+':'+link.consumer;if(!byPair.has(id)||link.origin==='inherited')byPair.set(id,link);}
 return {...result,scopeContractVersion,obligationInventory:work.flatMap(w=>brief(w).obligations.map(o=>({...o,workId:w.id,foundation:!!w.foundation}))),qualityReview:{completed:true,status:pendingReview.length?'needs_human_review':'passed',requiresAcknowledgement:pendingReview.length>0,findings:pendingReview,rounds:reviewRounds,checks:['semantic_coverage','implementation_overlap']},dependencyLinks:[...byPair.values()]};
}
module.exports={brief,draftStories,qualityFindings,exactOverlap,feedbackRecords,feedbackForBatch,build};
