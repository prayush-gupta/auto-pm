'use strict';
const {hash}=require('../planning-modes.cjs');
const {stableId}=require('../bootstrap/publication.cjs');
const {assumptions}=require('./story-deduplication.cjs');
const VERSION='work-first-v1';
const unique=values=>[...new Set(values)];
const refs=values=>[...new Map(values.map(r=>[r.sectionId,r])).values()];
const brief=w=>({id:w.id,title:w.title,outcome:w.outcome,foundation:!!w.foundation,responsibilities:w.responsibilities||[w.outcome],approvedDecisions:w.approvedDecisions||[],unresolvedDecisions:w.groomingQuestions||[]});
function pack(items,cap){
 const groups=[];let current=[],size=0;
 for(const item of items){const n=Math.ceil(Buffer.byteLength(JSON.stringify(brief(item)))/3);if(n>cap)throw Error('A planning work item exceeds the bounded model input. Reduce its scope and retry.');if(current.length&&size+n>cap){groups.push(current);current=[];size=0;}current.push(item);size+=n;}
 if(current.length)groups.push(current);return groups;
}
function inventory(initiatives,foundation,namespace,sections=[]){
 const applicable=item=>refs([...(item.references||[]),...(item.deliveryItems||[]).flatMap(i=>i.references||[])]).filter(r=>sections.some(s=>s.sectionId===r.sectionId));
 const declared=foundation.map(item=>({id:stableId(namespace+':foundation:'+item.id),title:item.title,outcome:item.outcome,foundation:true,initiativeIds:[],planningItemIds:[item.id],requirementIds:item.requirementIds||[],...(item.componentIds?{componentIds:item.componentIds,decisionIds:item.decisionIds}:{}),dependsOnItems:item.dependsOn||[],references:applicable(item),uncertainty:[],approvedDecisions:item.approvedDecisions||[],groomingQuestions:[],responsibilities:[item.outcome],originIds:['foundation:'+item.id]}));
 for(const item of initiatives){
  // An initiative may contain both engineering prerequisites and feature scope.
  // Split its declared scope before matching so deduplication cannot drag its
  // unrelated feature responsibilities into the Foundation Epic.
  const outcomes=unique((item.scope?.length?item.scope:[item.purpose||item.outcome]).filter(Boolean));
  for(const outcome of outcomes){const origin='initiative:'+item.id+':'+hash(outcome);declared.push({id:stableId(namespace+':'+origin),title:item.title,outcome,foundation:false,initiativeIds:[item.id],planningItemIds:(item.deliveryItems||[]).map(i=>i.id),requirementIds:unique([...(item.requirementIds||[]),...(item.deliveryItems||[]).flatMap(i=>i.requirementIds||[])]),...(item.deliveryItems?.some(i=>i.componentIds)?{
   componentIds:unique(item.deliveryItems.flatMap(i=>i.componentIds||[])),decisionIds:unique(item.deliveryItems.flatMap(i=>i.decisionIds||[]))}:{}),
   dependsOnItems:(item.deliveryItems||[]).flatMap(i=>i.dependsOn||[]),references:applicable(item),uncertainty:item.uncertainty||[],approvedDecisions:item.approvedDecisions||[],groomingQuestions:(item.uncertainty||[]).map(u=>u.issue),responsibilities:[outcome],originIds:[origin]});}
 }
 if(!declared.length)throw Error('No initiatives or Foundation work are available');
 return declared;
}
function partition(input,groups,key='memberIds'){
 const known=new Map(input.map(w=>[w.id,w])),seen=new Set();
 for(const group of groups){if(!group[key]?.length)throw Error('Empty planning group');for(const id of group[key]){if(!known.has(id)||seen.has(id))throw Error('Unknown or repeated planning identity: '+id);seen.add(id);}}
 if(seen.size!==known.size){const missing=[...known.keys()].filter(id=>!seen.has(id));throw Error('Planning omitted work; every input must appear exactly once. Missing '+key+': '+missing.join(', ')+'. Return the complete grouping including these IDs.');}
 return known;
}
function merge(input,response,namespace){
 // The application owns the inventory. The model proposes merges, not a full
 // replacement list. Missing suggestions leave original work untouched.
 const known=new Map(input.map(w=>[w.id,w]));
 if(known.size!==input.length)throw Error('Duplicate input work identity');
 const parent=new Map(input.map(w=>[w.id,w.id]));
 const find=id=>{const p=parent.get(id);if(p!==id)parent.set(id,find(p));return parent.get(id);};
 for(const group of response.groups){
  const ids=unique(group.memberIds||[]);
  for(const id of ids)if(!known.has(id))throw Error('Unknown planning identity: '+id);
  for(const id of ids.slice(1))parent.set(find(id),find(ids[0]));
 }
 const groups=new Map();for(const item of input){const key=find(item.id);if(!groups.has(key))groups.set(key,[]);groups.get(key).push(item);}
 const complete=[...groups.values()].map(members=>({memberIds:members.map(m=>m.id)}));
 partition(input,complete);
 return complete.map(group=>{
  const members=group.memberIds.map(id=>known.get(id)),ids=unique(members.flatMap(m=>m.originIds)).sort(),canonical=members.find(m=>m.foundation)||members[0];
  return {id:stableId(namespace+':work:'+hash(ids)),title:canonical.title,outcome:unique(members.map(m=>m.outcome)).join('\n'),foundation:members.some(m=>m.foundation),originIds:ids,responsibilities:unique(members.flatMap(m=>m.responsibilities||[m.outcome])),
   approvedDecisions:unique(members.flatMap(m=>m.approvedDecisions||[])),initiativeIds:unique(members.flatMap(m=>m.initiativeIds||[])),planningItemIds:unique(members.flatMap(m=>m.planningItemIds||[])),requirementIds:unique(members.flatMap(m=>m.requirementIds||[])),...(members.some(m=>m.componentIds)?{componentIds:unique(members.flatMap(m=>m.componentIds||[])),
   decisionIds:unique(members.flatMap(m=>m.decisionIds||[]))}:{}),dependsOnItems:unique(members.flatMap(m=>m.dependsOnItems||[])),references:refs(members.flatMap(m=>m.references||[])),uncertainty:assumptions(members.flatMap(m=>m.uncertainty||[])),groomingQuestions:unique(members.flatMap(m=>m.groomingQuestions||[]))};
 });
}
// Every incoming batch is compared with EVERY prior registry page. No
// similarity shortlist can accidentally miss equivalent work in another batch.
async function deduplicate(items,{project,namespace,cap,call,progress}){
 let registry=[];
 for(const incoming of pack(items,cap/2)){
  let working=incoming;
  const pages=pack(registry,cap/2),next=[];
  for(const page of pages){
   const input=[...page,...working];
   const response=await call('workDedup',{project,work:input.map(brief)},value=>merge(input,value,namespace));
   const merged=merge(input,response,namespace),touch=new Set(working.flatMap(w=>w.originIds));
   working=merged.filter(w=>w.originIds.some(id=>touch.has(id)));
   next.push(...merged.filter(w=>!w.originIds.some(id=>touch.has(id))));
  }
  if(!pages.length){const response=await call('workDedup',{project,work:working.map(brief)},value=>merge(working,value,namespace));working=merge(working,response,namespace);}
  registry=[...next,...working];await progress({stage:'Deduplicating combined work',completed:registry.length,total:items.length});
 }
 return registry;
}
function draftStories(work,response,namespace){
 const known=new Map(work.map(w=>[w.id,w])),covered=new Set();
 const declared=[...response.stories];
 if(work.some(item=>!declared.some(s=>s.workIds.includes(item.id))))throw Error('Stories omit approved work; return bounded scopes for every obligation. No broad fallback is permitted.');
 const sliceIds=new Map();
 const obligations=new Map(work.flatMap(w=>(w.responsibilities||[w.outcome]).map(r=>[JSON.stringify([w.id,r]),0])));
 for(const [storyIndex,s] of declared.entries()){
  if(!s.scope?.length||!s.exclusions?.length||!s.verificationCondition?.trim()||!s.obligationCoverage?.length)throw Error('Every story requires included scope, exclusions, verificationCondition and obligationCoverage');
  for(const c of s.obligationCoverage){const key=JSON.stringify([c.workId,c.responsibility]);if(!s.workIds.includes(c.workId)||!obligations.has(key))throw Error('Unknown story obligation');if(!s.scope.includes(c.deliverySlice))throw Error('Each obligation allocation needs an exact included delivery slice. Mismatch in stories['+storyIndex+'] ('+s.title+'): '+JSON.stringify({workId:c.workId,responsibility:c.responsibility,deliverySlice:c.deliverySlice,includedScope:s.scope})+'. Copy deliverySlice verbatim from this story scope; do not paraphrase it or use the responsibility text unless it is also an included scope entry. Preserve approved obligations and bounded story scope. Return the complete corrected stories array.');const slice=JSON.stringify([c.workId,c.responsibility,c.deliverySlice]);if(sliceIds.has(slice)){const prior=sliceIds.get(slice);throw Error('Every delivery slice must be allocated exactly once without duplicate implementation. Duplicate allocation '+JSON.stringify({workId:c.workId,responsibility:c.responsibility,deliverySlice:c.deliverySlice})+' in stories['+prior+'] ('+declared[prior].title+') and stories['+storyIndex+'] ('+s.title+'). Keep one allocation for this implementation; use distinct complementary deliverySlice values only for independently deliverable behavior. Return the complete corrected stories array with all approved obligations covered.');}sliceIds.set(slice,storyIndex);obligations.set(key,obligations.get(key)+1);}
  if(s.scope.some(scope=>!s.obligationCoverage.some(c=>c.deliverySlice===scope)))throw Error('Included scope lacks approved obligation coverage');
 }
 if([...obligations.values()].some(n=>n<1))throw Error('Every approved obligation must be covered without omitted responsibilities');
 const stories=declared.map((s,index)=>{
  if(!s.workIds.length||new Set(s.workIds).size!==s.workIds.length||s.workIds.some(id=>!known.has(id)))throw Error('Story references unknown or repeated work');
  const members=s.workIds.map(id=>known.get(id));members.forEach(w=>covered.add(w.id));
  if(members.some(w=>w.foundation)&&members.some(w=>!w.foundation))throw Error('Foundation and feature work need separate stories');
  const titleKey=hash([s.workIds.slice().sort(),s.scope,s.exclusions,s.verificationCondition,s.obligationCoverage]);
  return {...merge(members,{groups:[{memberIds:s.workIds}]},namespace)[0],title:s.title,outcome:s.outcome,id:stableId(namespace+':candidate:'+hash([s.workIds.slice().sort(),titleKey])),originIds:[stableId(namespace+':candidate:'+hash([s.workIds.slice().sort(),titleKey]))],scope:[...s.scope],exclusions:[...s.exclusions],verificationCondition:s.verificationCondition,obligationCoverage:s.obligationCoverage,responsibilities:[...s.scope],groomingQuestions:unique(s.groomingQuestions)};
 });
 if(covered.size!==known.size)throw Error('Stories omit deduplicated work');return stories;
}
function topological(stories,links){
 const byId=new Map(stories.map(s=>[s.id,s])),incoming=new Map(stories.map(s=>[s.id,new Set()]));
 if(byId.size!==stories.length)throw Error('Duplicate master story ID');
 for(const link of links){const from=byId.get(link.producer),to=byId.get(link.consumer);if(!from||!to||from===to)throw Error('Unknown or self story dependency');if(to.foundation&&!from.foundation)throw Error('Foundation cannot depend on feature work');incoming.get(to.id).add(from.id);}
 const result=[],done=new Set();
 while(result.length<stories.length){const ready=stories.filter(s=>!done.has(s.id)&&[...incoming.get(s.id)].every(id=>done.has(id))).sort((a,b)=>Number(b.foundation)-Number(a.foundation)||a.id.localeCompare(b.id));if(!ready.length)throw Error('Story dependencies contain a cycle');for(const s of ready){result.push({...s,dependencies:[...incoming.get(s.id)].sort(),executionOrder:result.length+1});done.add(s.id);}}
 return result;
}
function inheritedLinks(stories){
 const links=[];
 for(const to of stories)for(const dep of to.dependsOnItems||[]){const producers=stories.filter(s=>s.planningItemIds.includes(dep));if(!producers.length)throw Error('Development prerequisite has no story: '+dep);for(const from of producers)if(from.id!==to.id)links.push({producer:from.id,consumer:to.id,reason:'Approved Foundation/development prerequisite '+dep,origin:'inherited'});}
 // Foundation is the engineering prerequisite for feature execution. It is
 // explicit in the story graph rather than inferred later from Epic order.
 const foundations=stories.filter(s=>s.foundation);
 for(const to of stories.filter(s=>!s.foundation))for(const from of foundations)links.push({producer:from.id,consumer:to.id,reason:'Complete approved Foundation work before feature execution',origin:'inherited'});
 return links;
}
function categoryGroups(stories,topics,response,namespace){
 const known=new Map(topics.map(t=>[t.id,t])),storyIds=new Set(stories.map(s=>s.id)),assigned=new Set(),groups=[];
 for(const group of response.groups){
  if(group.topicId!=='new'&&!known.has(group.topicId))throw Error('Unknown reporting Epic');
  if(group.storyIds.some(id=>!storyIds.has(id)))throw Error('Unknown story in reporting Epic');
  const ids=unique(group.storyIds).filter(id=>!assigned.has(id));ids.forEach(id=>assigned.add(id));if(!ids.length)continue;
  const prior=known.get(group.topicId),id=prior?.id||stableId(namespace+':topic:'+group.title.normalize('NFKC').trim().toLowerCase());
  groups.push({id,title:prior?.title||group.title,purpose:prior?.purpose||group.purpose,storyIds:ids});
 }
 const missing=stories.filter(s=>!assigned.has(s.id));
 if(missing.length){const prior=topics.find(t=>t.title==='Additional delivery work');groups.push({id:prior?.id||stableId(namespace+':topic:additional delivery work'),title:'Additional delivery work',purpose:'Uncategorised delivery outcomes retained for plan review',storyIds:missing.map(s=>s.id)});}
 partition(stories,groups,'storyIds');return groups;
}

function assemble(stories,topics,namespace,manifestId){
 const foundation=stories.filter(s=>s.foundation),features=stories.filter(s=>!s.foundation);
 partition(features,topics,'storyIds');
 const make=(topic,members,kind)=>({id:topic.id,title:topic.title,purpose:topic.purpose,kind,scope:members.map(s=>s.outcome),exclusions:[],references:refs(members.flatMap(s=>s.references)),storyGuidance:kind==='foundation'?'Auto-PM Foundation Epic. Manifest '+(manifestId||'approved Foundation layer'):'Stories already drafted in the master plan; grooming supplies detail.',uncertainty:[],storyIds:members.map(s=>s.id),initiativeIds:unique(members.flatMap(s=>s.initiativeIds)),requirementIds:unique(members.flatMap(s=>s.requirementIds)),rationale:'Reporting topic for the existing master stories'});
 const epics=[make({id:stableId(namespace+':foundation-epic'),title:'Foundation',purpose:foundation.length?'Deliver the approved Foundation work':'Approved Foundation layer requires no implementation work'},foundation,'foundation'),...topics.map(t=>make(t,stories.filter(s=>t.storyIds.includes(s.id)),'feature'))];
 const parent=new Map(epics.flatMap(e=>e.storyIds.map(id=>[id,e.id])));
 return {pipeline:VERSION,scopeContractVersion:2,epics,masterStories:stories.map(s=>({...s,parentId:parent.get(s.id),acceptanceCriteria:[],uncertainty:[],groomingQuestions:unique(s.groomingQuestions||[])})),dependencyLinks:stories.flatMap(s=>s.dependencies.map(producer=>({producer,consumer:s.id}))),uncertainty:[],groomingQuestions:unique(stories.flatMap(s=>[...(s.groomingQuestions||[]),...(s.uncertainty||[]).map(u=>u.issue)])),coverage:{initiatives:unique(stories.flatMap(s=>s.initiativeIds)),foundationItems:unique(foundation.flatMap(s=>s.planningItemIds)),blocking:false}};
}
async function build({project,namespace,initiatives,foundation,sections,manifestId,cap=3500,call,progress=async()=>{}}){
 const combined=inventory(initiatives,foundation,namespace,sections);
 await progress({stage:'Combining initiatives and approved Foundation work',completed:combined.length,total:combined.length});
 const work=await deduplicate(combined,{project,namespace,cap,call,progress});
 const candidates=[];
 for(const batch of [...pack(work.filter(w=>w.foundation),cap),...pack(work.filter(w=>!w.foundation),cap)]){await progress({stage:'Drafting master stories',completed:candidates.length,total:work.length});const response=await call('masterStories',{project,work:batch.map(brief)},value=>draftStories(batch,value,namespace));candidates.push(...draftStories(batch,response,namespace));}
 // Bounded delivery slices are immutable after scope review, even with shared work IDs.
 const master=candidates;
 const links=inheritedLinks(master);
 topological(master,links); // Approved prerequisites must be valid before inference.
 await progress({stage:'Drafting story execution dependencies',completed:0,total:master.length});
 // All proposed edges in one response enter the same consumer. Excluding
 // producers reachable from that consumer makes the whole response acyclic,
 // rather than merely forbidding cycles against earlier batches.
 for(const consumer of master)for(const page of pack(master,cap/2)){
  const consumers=[consumer];
  const next=new Map(master.map(s=>[s.id,[]]));for(const link of links)next.get(link.producer).push(link.consumer);
  const reaches=(from,target,seen=new Set())=>{if(from===target)return true;if(seen.has(from))return false;seen.add(from);return next.get(from).some(id=>reaches(id,target,seen));};
  const producers=page.filter(p=>!(consumer.foundation&&!p.foundation)&&!reaches(consumer.id,p.id)&&!links.some(l=>l.producer===p.id&&l.consumer===consumer.id));
  if(!producers.length)continue;
  const validate=value=>{if(value.links.some(l=>!consumers.some(s=>s.id===l.consumer)||!producers.some(s=>s.id===l.producer)||!l.reason.trim()))throw Error('Dependency references work outside the supplied inventory');topological(master,[...links,...value.links]);};
  const forbiddenLinks=consumers.flatMap(c=>producers.filter(p=>reaches(c.id,p.id)||c.foundation&&!p.foundation).map(p=>({producer:p.id,consumer:c.id})));
  const response=await call('storyDependencies',{project,consumers:consumers.map(brief),producers:producers.map(brief),forbiddenLinks},validate);validate(response);links.push(...response.links.map(l=>({...l,origin:'draft'})));
 }
 const ordered=topological(master,links),topics=[];
 await progress({stage:'Grouping completed master stories into reporting Epics',completed:0,total:ordered.length});
 for(const batch of pack(ordered.filter(s=>!s.foundation),cap/2)){
  const input={project,stories:batch.map(brief),topics:topics.map(({id,title,purpose})=>({id,title,purpose}))};
  const response=await call('storyCategories',input,value=>categoryGroups(batch,topics,value,namespace));
  for(const group of categoryGroups(batch,topics,response,namespace)){const existing=topics.find(t=>t.id===group.id);if(existing)existing.storyIds.push(...group.storyIds);else topics.push(group);}
 }
 const result=assemble(ordered,topics,namespace,manifestId),byPair=new Map();for(const link of links){const id=link.producer+':'+link.consumer;if(!byPair.has(id)||link.origin==='inherited')byPair.set(id,link);}result.dependencyLinks=[...byPair.values()];
 return result;
}
module.exports={VERSION,pack,inventory,partition,merge,deduplicate,draftStories,topological,inheritedLinks,categoryGroups,assemble,build};
