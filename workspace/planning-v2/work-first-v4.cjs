'use strict';
const base=require('./work-first.cjs'),v3=require('./work-first-v3.cjs'),{hash}=require('../planning-modes.cjs'),{stableId}=require('../bootstrap/publication.cjs');
function invalid(kind,details){const data={kind,...details};return Object.assign(Error(JSON.stringify({validationErrors:[data],nextAction:'Correct the candidate using the supplied work and slice IDs; preserve approved scope.'})),{code:'PLANNING_CONTENT_INVALID',validationErrors:[data]});}
function draftStories(work,response,namespace){
 const known=new Map(work.map(w=>[w.id,w])),seen=new Set(),ids=new Set();
 const stories=response.stories.map((s,index)=>{
  if(!s.workIds.length||new Set(s.workIds).size!==s.workIds.length||s.workIds.some(id=>!known.has(id)))throw invalid('unknown_work',{storyIndex:index,allowedWorkIds:[...known.keys()],affectedCandidate:s});
  const members=s.workIds.map(id=>known.get(id));if(new Set(members.map(w=>!!w.foundation)).size>1)throw invalid('mixed_foundation_feature',{storyIndex:index});
  if(!s.deliverySlices?.length||s.deliverySlices.some(d=>!d.description?.trim())||!s.exclusions?.length||!s.verificationCondition?.trim())throw invalid('missing_story_boundary',{storyIndex:index,affectedCandidate:s});
  const id=stableId(namespace+':story:'+hash({...s,workIds:s.workIds.slice().sort()}));if(ids.has(id))throw invalid('duplicate_story',{storyIndex:index});ids.add(id);s.workIds.forEach(id=>seen.add(id));
  const slices=s.deliverySlices.map((d,i)=>({id:stableId(id+':slice:'+i),description:d.description,obligationIds:[]}));
  return {...base.merge(members,{groups:[{memberIds:s.workIds}]},namespace)[0],id,workIds:[...s.workIds],originIds:[id],title:s.title,outcome:s.outcome,scope:slices.map(d=>d.description),deliverySlices:slices,obligationCoverage:[],exclusions:[...s.exclusions],verificationCondition:s.verificationCondition,responsibilities:slices.map(d=>d.description),groomingQuestions:[...new Set(s.groomingQuestions||[])]};
 });
 if(seen.size!==known.size)throw invalid('missing_work_candidates',{missing:work.filter(w=>!seen.has(w.id)).map(v3.brief),affectedCandidates:response.stories});
 return stories;
}
function coverageInput(project,work,stories){return {project,work:work.map(v3.brief),stories:stories.map(s=>({id:s.id,workIds:s.workIds,title:s.title,verificationCondition:s.verificationCondition,deliverySlices:s.deliverySlices.map(d=>({id:d.id,description:d.description}))}))};}
function validateCoverage(input,response){
 const obligations=new Map(input.work.flatMap(w=>w.obligations.map(o=>[o.id,{...o,workId:w.id}]))),slices=new Map(input.stories.flatMap(s=>s.deliverySlices.map(d=>[d.id,{...d,storyId:s.id,workIds:s.workIds}])));
 const missing=[...obligations.keys()].filter(id=>!Object.hasOwn(response.coverage,id));if(missing.length)throw invalid('missing_coverage_decisions',{missing,affectedCandidate:response});
 for(const [id,refs] of Object.entries(response.coverage)){
  const obligation=obligations.get(id);if(!obligation)throw invalid('unknown_obligation',{obligationId:id});
  if(!Array.isArray(refs)||new Set(refs).size!==refs.length)throw invalid('repeated_slice_reference',{obligationId:id});
  for(const sliceId of refs)if(!slices.has(sliceId)||!slices.get(sliceId).workIds.includes(obligation.workId))throw invalid('invalid_slice_reference',{obligationId:id,sliceId,allowedSliceIds:[...slices.values()].filter(s=>s.workIds.includes(obligation.workId)).map(s=>s.id)});
 }
 return response;
}
function applyCoverage(input,response,drafts){
 validateCoverage(input,response);const stories=structuredClone(drafts),bySlice=new Map(stories.flatMap(s=>s.deliverySlices.map(d=>[d.id,{story:s,slice:d}]))),findings=[];
 for(const work of input.work)for(const obligation of work.obligations){
  const refs=response.coverage[obligation.id];
  if(!refs.length)findings.push({kind:'missing_behavior',structural:true,storyIds:stories.filter(s=>s.workIds.includes(work.id)).map(s=>s.id),sliceIds:[],obligationIds:[obligation.id],reason:'No drafted slice implements the approved responsibility: '+obligation.responsibility});
  for(const deliverySliceId of refs){const {story,slice}=bySlice.get(deliverySliceId);slice.obligationIds.push(obligation.id);story.obligationCoverage.push({workId:work.id,obligationId:obligation.id,deliverySliceId});}
 }
 for(const s of stories)for(const d of s.deliverySlices)if(!d.obligationIds.length)findings.push({kind:'unsupported_scope',structural:true,storyIds:[s.id],sliceIds:[d.id],obligationIds:[],reason:'Drafted slice has no approved obligation allocation: '+d.description});
 return {stories,findings};
}
async function draftBatch(work,{project,namespace,call,feedback,progress}){
 const response=await call('sliceDrafts',{project,work:work.map(v3.brief),reviewFeedback:feedback},value=>draftStories(work,value,namespace));
 const drafts=draftStories(work,response,namespace),input=coverageInput(project,work,drafts);
 await progress({stage:'Allocating approved obligations to application-owned slices'});
 const allocations=await call('sliceCoverage',input,value=>validateCoverage(input,value));
 return applyCoverage(input,allocations,drafts);
}
async function build(options){return v3.build({...options,scopeContractVersion:4,draftBatch});}
module.exports={draftStories,coverageInput,validateCoverage,applyCoverage,build};
