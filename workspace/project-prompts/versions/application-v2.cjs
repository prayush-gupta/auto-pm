'use strict';
const {hash,checkInstructions}=require('../catalog.cjs');
const {validateSchema}=require('./grooming-v1.cjs');
function contextFor(_key,context){
 if(!context?.project?.id||!Array.isArray(context.messages)||!Array.isArray(context.references)||context.responseContract?.type!=='object')throw Object.assign(Error('Current project, typed conversation, reference identities and code-owned response contract are required.'),{status:400,code:'PROMPT_CONTEXT_INVALID'});
 if(context.messages.some(m=>!['user','assistant'].includes(m.role)||typeof m.content!=='string'))throw Error('Unsupported conversation role');
 if(context.references.some(r=>typeof r.id!=='string'||typeof r.hash!=='string'))throw Error('Invalid reference identity');
 return {project:context.project,messages:context.messages,payload:context.payload||null,references:context.references,responseContract:context.responseContract,task:context.task||''};
}
const schemaFor=(_key,context)=>context.responseContract;
function assemble({key,entry,instructions,context,model,correction}){
 checkInstructions(instructions,entry);const data=contextFor(key,context),schema=schemaFor(key,data);
 const {responseContract,...authorizedContext}=data;
 let messages=[{role:'system',content:entry.rules+'\nMandatory code-owned JSON contract: '+JSON.stringify(schema)},
 {role:'user',content:JSON.stringify({editable_instructions:instructions,authorized_context:authorizedContext,...(correction?{validation_errors:String(correction).slice(0,2000)}:{})})}];
 messages=require('../../research-prompt.cjs').request({messages},entry.role).messages;
 if(model.capacity&&/^(doc|research)\./.test(key))
  messages=require('../../document-input.cjs').fitMessages({...model.capacity,outputTokens:model.outputTokens},messages,schema);
 const {estimatedInputTokens:estimatedTokens}=require('../../profile-capacity.cjs').inputBudget(model?.capacity,{messages});
 const outputTokens=model.capacity&&/^(doc|research)\./.test(key)
  ?require('../../profile-capacity.cjs').fitReply({...model.capacity,outputTokens:model.outputTokens},{messages,format:schema},entry.role).outputTokens
  :model.outputTokens;
 if(estimatedTokens+outputTokens+512>model.contextTokens)throw Object.assign(Error('Complete artifact context exceeds the saved model budget. Reduce artifact scope or select a larger context; required data was not silently removed.'),{status:413,code:'PROMPT_CONTEXT_LIMIT'});
 return {messages,estimatedTokens,outputTokens,contextHash:hash(data),provenance:{projectId:data.project.id,projectVersion:data.project.version,references:data.references.map(({id,hash,revision})=>({id,hash,revision}))}};
}
function validateOutput(key,output,context){
 const data=contextFor(key,context);validateSchema(data.responseContract,output);
 const payload=data.payload;
 if(key.startsWith('runner.'))require('../runner-paths.cjs').validateFiles(key,output.files,require('../runner-paths.cjs').markdown(payload?.architecture),payload?.context?.execution_profile);
 if(key==='requirements.compareBatch'){
  const matches=output.matches,allowed=new Set((payload||[]).map(p=>p.id));
  if(matches.length!==allowed.size||new Set(matches.map(m=>m.id)).size!==allowed.size||matches.some(m=>!allowed.has(m.id)))throw Error('Requirement comparison must cover every exact pair identity once');
 }
 if(key==='backlog.classify'){
  const inputs=new Map((payload?.initiatives||[]).map(i=>[i.key,i]));
  if(output.candidates.length!==inputs.size||new Set(output.candidates.map(c=>c.key)).size!==inputs.size||output.candidates.some(c=>!inputs.has(c.key)))throw Error('Classification must cover every initiative once');
  if(output.candidates.some(c=>{const i=inputs.get(c.key),quote=i.discoveryEvidence||i.evidence||c.evidence;return typeof quote!=='string'||!payload.text?.includes(quote)}))throw Error('Classification requires verbatim source evidence');
 }
 if(key==='backlog.reviewMatch'&&output.matches.some(m=>!payload?.some(p=>p.key===m.key&&p.candidates.some(c=>c.id===m.reviewId))))throw Error('Review match is outside its authorized shortlist');
 if(key==='reconcile.extract'&&output.facts.some(f=>!payload?.text?.includes(f.verbatim)))throw Error('Extracted facts require verbatim source evidence');
 if(key==='backlog.storyPlan'&&output.newStories){
  const restored=require('../../planning-slice.cjs').restoreLockedStories(output,payload?.previous||[]);
  const keys=restored.map(s=>s.key||s.tempId);
  if(new Set(keys).size!==keys.length)throw Error('Story identities must be unique');
  const allowed=new Set(keys);
  for(const story of restored)if(story.dependsOn.some(id=>!allowed.has(id)||id===(story.key||story.tempId)))throw Error('Story dependency is outside the proposed plan');
  const edges=new Map(restored.map(s=>[s.key||s.tempId,s.dependsOn])),active=new Set(),done=new Set();
  const visit=id=>{if(active.has(id))throw Error('Story dependencies contain a cycle');if(done.has(id))return;active.add(id);edges.get(id).forEach(visit);active.delete(id);done.add(id);};keys.forEach(visit);
 }
 const ids=new Set(data.references.map(r=>r.id)),urls=new Set(data.references.map(r=>r.url).filter(Boolean));
 const inspect=value=>{if(typeof value==='string'){
  for(const m of value.matchAll(/\[((?:EV-\d+|Q\d+-S\d+|S\d+))\]/g))if(!ids.has(m[1]))throw Error('Output cites an unknown or inaccessible evidence identity');
  for(const m of value.matchAll(/\]\(<?(https?:\/\/[^\s)>]+)>?\)/g))if(!urls.has(m[1]))throw Error('Output links to an unauthorized evidence URL');
 }else if(value&&typeof value==='object')Object.values(value).forEach(inspect);};inspect(output);
 if(key==='criteria.generate'&&output.criteria.some(c=>!/^Given .+,\s*When .+,\s*Then .+/i.test(c)))throw Error('Acceptance criteria must use one-line Given/When/Then statements');
 if(key==='research.web'&&output.sourceIds.some(id=>!ids.has(id)))throw Error('Public findings cite unknown source identities');
 if(key.startsWith('research.page')&&data.payload?.targetPage?.headings){
  const sections=new Map(output.markdown.split(/^##[ \t]+/m).slice(1).map(section=>{const [title,...body]=section.split(/\r?\n/);return [title.trim(),body.join('\n').trim()];}));
  for(const heading of data.payload.targetPage.headings)if(!sections.get(heading))throw Error('Research page omitted required section content: '+heading);
 }
 if(key==='intake.answerMap'&&data.payload?.questions){const allowed=new Set(data.payload.questions.map(q=>q.id));if(Object.keys(output.question_answers).some(id=>!allowed.has(id)))throw Error('Answer map invents an existing question identity');}
 if(key==='doc.review'&&data.payload?.featureRegister){const ids=new Set(data.payload.featureRegister.map(f=>f.id));if(output.issues?.some(i=>i.featureId&&!ids.has(i.featureId)))throw Error('Review references an unknown registered feature');}
 if(key.startsWith('doc.')&&key!=='doc.review'&&data.payload?.key){
  const contracts=require('../../artifact-contracts.cjs'),artifact=data.payload.key;
  const body=output.markdown||contracts.renderSections(output.sections);
  const structured=artifact.startsWith('technical/lld/')?output.qaCases:artifact.startsWith('functional/features/')?output.criteria:null;
  contracts.validateArtifact(artifact,body,structured,data.payload.linkedCriteria||[]);
  if(key==='doc.backlog'&&output.workBreakdown&&data.payload.storyComponents){
   const criteria=Object.fromEntries((data.payload.upstream||[]).filter(x=>x.key?.startsWith('functional/features/')).map(x=>[x.key.split('/').at(-1),Array.isArray(x.data)?x.data:x.data?.criteria||[]]));
   contracts.validateStories(output.workBreakdown,criteria,data.payload.storyComponents,data.payload.storyBudget);
  }
 }
 return output;
}
async function inferValidated({key,entry,instructions,context,model,infer,checkAccess}){
 let error;for(let attempt=0;attempt<(model.provider==='openai_compatible'?1:3);attempt++){
  await checkAccess();const request=assemble({key,entry,instructions,context,model,correction:error?.message}),schema=schemaFor(key,context);
  const result=await infer({...request,schema,model:{...model,outputTokens:request.outputTokens},attempt});await checkAccess();
  try{if(result.done_reason==='length')throw Error('Artifact output was truncated');const output=result.message?JSON.parse(result.message.content):result;return {output:validateOutput(key,output,context),request,result};}catch(e){if(model.provider==='openai_compatible')throw Object.assign(Error('Provider output failed validation: '+e.message),{code:'CLOSED_OUTPUT_INVALID',noRetry:true,providerError:true});error=e;}
 }
 throw Object.assign(Error('Artifact output failed validation after two repairs. Nothing was published.'),{status:422,code:'PROMPT_OUTPUT_INVALID',cause:error});
}
module.exports={contextFor,schemaFor,assemble,validateOutput,inferValidated};
