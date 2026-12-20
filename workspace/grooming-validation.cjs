'use strict';
const {setReconciliationFlag}=require('./grooming-mode.cjs');
// Successful generation is a reviewable draft. Content findings never authorize
// development or discard the generated text; tracker writes remain fenced.
function parse(raw){
 if(typeof raw!=='string'||!raw.trim())throw Error('Grooming generation returned no content');
 try{const value=JSON.parse(raw.replace(/^```(?:json)?\s*/i,'').replace(/\s*```$/,'').trim());if(value&&typeof value==='object'&&!Array.isArray(value))return value;}catch{}
 return {raw_grooming_output:raw,validation_findings:['The generated draft was not a JSON object; its full text is retained for review.']};
}
function findings(output,context={}){
 const notes=[...(Array.isArray(output.validation_findings)?output.validation_findings:[]),...(Array.isArray(output.validation_report?.findings)?output.validation_report.findings:[])];
 const list=name=>Array.isArray(output[name])?output[name]:[];
 if(!output.user_story?.as_a||!output.user_story?.i_want||!output.user_story?.so_that)notes.push('The user-story statement is incomplete.');
 for(const key of ['acceptance_criteria','dependencies','technical_considerations','ambiguities','risks'])if(!Array.isArray(output[key])||output[key].some(v=>typeof v!=='string'||!v.trim()))notes.push(key+' is missing or contains invalid entries. The original output is retained.');
 if(list('acceptance_criteria').length<3)notes.push('Fewer than three acceptance criteria were generated.');
 if(typeof output.ready_for_development!=='boolean')notes.push('The model readiness value is missing or invalid.');
 if(output.ready_for_development===false)notes.push('The model did not recommend readiness; human review is required.');
 for(const item of context.issues||[])notes.push('Source review: '+String(item));
 return [...new Set(notes.map(String))];
}
function output(value,context,validate){
 const notes=findings(value,context);
 try{validate?.();}catch(error){notes.push('Validation finding: '+error.message);}
 return {...value,validation_report:{mode:'advisory',approval_required:true,findings:[...new Set(notes)]}};
}
function review(g,wp={}){
 const notes=findings(g,wp),text=v=>typeof v==='string'?v:JSON.stringify(v),list=v=>Array.isArray(v)?v.filter(x=>typeof x==='string'&&x.trim()):typeof v==='string'&&v.trim()?[v]:[];
 const rawQuestions=[...list(g.critical_ambiguities),...(Array.isArray(g.blocking_questions)?g.blocking_questions.map(q=>typeof q==='string'?q:q?.question).filter(q=>typeof q==='string'&&q.trim()):list(g.blocking_questions))];
 const open_questions=[...new Set(rawQuestions.map(q=>q.trim()))],fields={},parameters=wp.parameters||{},catalogue=wp.fields||{};
 const priority=parameters.priority??g.recommended_priority,matches=(catalogue.priorities||[]).filter(p=>typeof priority==='string'&&p.name.toLowerCase()===priority.toLowerCase());
 if(catalogue.writable?.priority&&matches.length===1&&Number.isSafeInteger(matches[0].id)&&matches[0].id>0)fields.priority_id=matches[0].id;
 else notes.push('Priority was not applied: no unique writable catalogue match.');
 const points=Object.hasOwn(parameters,'story_points')?parameters.story_points:g.story_points;
 if(catalogue.writable?.storyPoints&&[null,1,2,3,5,8,13].includes(points))fields.story_points=points;
 else notes.push('Story points were not applied: the value or field is invalid.');
 const category=parameters.category??g.category,categories=(catalogue.categories||[]).filter(c=>c.name===category);
 if(category&&catalogue.writable?.category&&categories.length===1&&Number.isSafeInteger(categories[0].id)&&categories[0].id>0)fields.category_id=categories[0].id;
 else if(category)notes.push('Category was not applied: no unique writable catalogue match.');
 const dependency_links=[],seen=new Set();
 for(const link of Array.isArray(g.dependency_links)?g.dependency_links:[]){
  if(Number.isSafeInteger(link?.work_package_id)&&link.work_package_id!==g.work_package_id&&(wp.dependencyCandidates||[]).some(c=>c.id===link.work_package_id)&&typeof link.reason==='string'&&link.reason.trim()&&link.reason.length<=1500&&!seen.has(link.work_package_id)&&dependency_links.length<12){dependency_links.push({work_package_id:link.work_package_id,reason:link.reason});seen.add(link.work_package_id);}
  else notes.push('A dependency link was not applied because its target or value was invalid.');
 }
 if(!Array.isArray(g.dependency_links))notes.push('Dependency links were missing or invalid; existing relations are preserved.');
 const section=(title,value)=>['### '+title,...(Array.isArray(value)?value.map(v=>'- '+text(v)):[text(value??'Not provided')])].join('\n');
 const us=g.user_story||{},draft=[
 '## AI Grooming Result',section('User story',us.as_a&&us.i_want&&us.so_that?`As a ${us.as_a}, I want ${us.i_want}, so that ${us.so_that}.`:g.user_story),
 section('Business rationale',g.business_rationale),'### Acceptance criteria\n'+(Array.isArray(g.acceptance_criteria)?g.acceptance_criteria.map(c=>'- [ ] '+text(c)).join('\n'):text(g.acceptance_criteria??'Not provided')),section('Dependencies',g.dependencies),section('Technical considerations',g.technical_considerations),section('Open questions',open_questions.length?open_questions:['None']),section('Noncritical ambiguities for later review',list(g.ambiguities).filter(q=>!open_questions.includes(q))),section('Risks',g.risks),
 ...(g.raw_grooming_output?[section('Generated draft',g.raw_grooming_output)]:[]),
 section('Review findings',notes.length?notes:['No additional validation findings.']),
 '### Review status\nAwaiting human approval. Grooming completion does not approve development.'
 ].join('\n\n');
 const original=wp.publication_description??wp.description??'',marker=String(g.consolidated_description||wp.saved_evidence_text||'').match(/<!-- auto-pm:evidence-packet:[a-f0-9]{64} -->/)?.[0]||'';
 return {valid:true,ready:open_questions.length===0,approval_required:true,fields,dependency_links,context_review_version:g.context_review_version,description:wp.answer_revision?.grooming_block ? wp.answer_revision.grooming_block+'\n\n'+original : setReconciliationFlag('<!-- auto-pm:grooming:start -->\n'+draft+'\n\n'+marker+'\n<!-- auto-pm:grooming:end -->')+'\n\n'+original,open_questions,provider:g.provider,model:g.model,work_package_id:g.work_package_id,lock_version:g.lock_version,validation_report:{mode:'advisory',approval_required:true,findings:[...new Set(notes)]},generated_output:g.generated_output??g};
}
async function report({tracker,projectId,storyId,resultId,generated,context}){
 const story=await tracker('GET','/api/v3/work_packages/'+storyId);
 if(story.id!==storyId||Number(story._links?.project?.href?.split('/').pop())!==projectId||!['user story','task'].includes(story._links?.type?.title?.toLowerCase()))throw Error('Grooming report story is outside the runtime project');
 const result=review({...generated,work_package_id:storyId},context);
 const reportText=['## Grooming validation report','Validation is advisory. The generated draft is retained. Human approval is required before development.',
 result.validation_report.findings.length?result.validation_report.findings.map(n=>'- '+n).join('\n'):'No content-validation findings.',
 result.open_questions.length?'### Pending questions\n'+result.open_questions.map(q=>'- '+q).join('\n'):'No pending questions.',
 '### Retained generated output',typeof result.generated_output==='string'?result.generated_output:JSON.stringify(result.generated_output,null,2)].join('\n\n');
 const chars=Array.from(reportText),parts=[];for(let i=0;i<chars.length;i+=12000)parts.push(chars.slice(i,i+12000).join(''));
 const activities=await require('./grooming-dependencies.cjs').collection(tracker,'/api/v3/work_packages/'+storyId+'/activities');
 for(const [i,part]of parts.entries()){
  const marker='Grooming validation reference: '+resultId, suffix=(i+1)+'/'+parts.length;
  const comment=part+'\n\n'+marker+' · '+suffix;
  const previous=part+'\n\n'+marker+' Â· '+suffix;
  if(activities.some(a=>a.comment?.raw===comment||a.comment?.raw===previous))continue;
  const receipt=await tracker('POST','/api/v3/work_packages/'+storyId+'/activities',{comment:{raw:comment}});
  if(receipt?.comment?.raw!==comment){const current=await require('./grooming-dependencies.cjs').collection(tracker,'/api/v3/work_packages/'+storyId+'/activities');if(!current.some(a=>a.comment?.raw===comment))throw Error('Grooming validation comment write was not confirmed');}
 }
 const current=await tracker('GET','/api/v3/work_packages/'+storyId);
 if(current.id!==storyId||Number(current._links?.project?.href?.split('/').pop())!==projectId||current.description?.raw!==story.description?.raw||current._links?.status?.href!==story._links?.status?.href||(generated.lock_version!==undefined&&generated.lock_version!==story.lockVersion))throw Error('Story changed while saving the grooming validation report; draft retained in comments');
 if(Number.isSafeInteger(current.lockVersion))result.lock_version=current.lockVersion;
 return result;
}
async function advisoryStep({tracker,projectId,storyId,expectedVersion,stage,run}){
 try{return await run();}catch(error){
  if(error.code!=='GROOMING_VALIDATION_FINDING')throw error;
  await report({tracker,projectId,storyId,resultId:stage+':'+storyId+':'+expectedVersion,context:{},generated:{lock_version:expectedVersion,validation_findings:[stage+': '+error.message],generated_output:error.generated_output??{finding:error.message}}});
  const story=await tracker('GET','/api/v3/work_packages/'+storyId);
  return {ok:true,data:{id:story.id,lockVersion:story.lockVersion},validation_report:{mode:'advisory',approval_required:true,findings:[error.message]}};
 }
}
function classifications(questions,existing){
 const {hash}=require('./planning-modes.cjs'),norm=s=>s.trim().toLowerCase().replace(/\s+/g,' ');
 return {results:questions.map((q,index)=>{const prior=questions.findIndex(p=>hash(p.scope)===hash(q.scope)&&norm(p.question)===norm(q.question)),target=existing.find(p=>['open','partial'].includes(p.state)&&hash(p.scope)===hash(q.scope)&&norm(p.question)===norm(q.question));return {index,canonical_index:prior,batch_index:target?null:prior<index?prior:null,classification:target||prior<index?'existing_open':'new_question',question_id:target?.id||null,scope:q.scope,justification:'Pending question retained for human review; content validation is advisory.',gap:'',evidence_ids:[]};})};
}
module.exports={parse,findings,output,review,report,advisoryStep,classifications};
