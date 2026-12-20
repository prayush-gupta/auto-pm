'use strict';
// Dedicated reconciliation agent. Tracker metadata never enters its input.
const rules=require('./grooming-input.cjs').regroomRules;
const omitted=['recommended_priority','story_points','category'];
function schema(){const s=structuredClone(require('./grooming-output.cjs').schema);for(const k of omitted)delete s.properties[k];s.required=s.required.filter(k=>!omitted.includes(k));s.properties.critical_ambiguities=structuredClone(s.properties.ambiguities);s.required.push('critical_ambiguities');return s;}
function sources(story){
 if(story._groomingPacket)return story._groomingPacket.manifest.sources.map(source=>({...source,excerpt:'',truncated:false}));
 const raw=story.description?.raw||'';
 return [...raw.matchAll(/^- \[(S\d+): ([^\n]+?)\]\((https?:\/\/[^\n)]+)\)([^\n]*)/gm)].map(m=>({id:m[1],title:m[2],url:m[3],revision:m[4].match(/revision (.+)/)?.[1]?.trim(),hash:raw.match(new RegExp(m[1]+'\\] [^\\n]*hash ([a-f0-9]{64})'))?.[1]||require('./grooming-context.cjs').digest(m[0]),excerpt:'',truncated:false})).filter((s,i,a)=>a.findIndex(x=>x.id===s.id)===i);
}
function hasDraft(story){
 return require('./grooming-mode.cjs').reconciliationEnabled(story.description?.raw||'');
}
function evidence(story,maxTokens=16000){
 const saved=require('./grooming-collected.cjs').strip(require('./grooming-review.cjs').strip(story.description?.raw||''));
 if(!hasDraft(story))throw Error('Reconciliation grooming must be checked in the saved description.');
 const text=require('./grooming-input.cjs').clean(require('./grooming-mode.cjs').stripGroomingFlag(saved),sources(story));
 if(require('./local-tokenizer.cjs').portable(text)>maxTokens)throw Object.assign(Error('Saved story and appended answers exceed re-grooming input capacity; nothing was discarded.'),{code:'GROOMING_CONFIGURATION_LIMIT',status:413});
 return text;
}
function messages(story,maxTokens){return [{role:'system',content:rules},{role:'user',content:evidence(story,maxTokens)}];}
function validateNormalized(output,fields,story){
 require('./project-prompts/assemble.cjs').validateSchema(schema(),output);
 if(output.critical_ambiguities.some(item=>!output.ambiguities.includes(item)))throw Error('Critical ambiguities must also appear in ambiguities.');
 if(output.ready_for_development&&(output.acceptance_criteria.length<3||output.critical_ambiguities.length||output.blocking_questions.length))throw Error('Re-grooming cannot mark an unresolved story ready.');
 require('./grooming-readiness.cjs').validate(output);
 return {...output,recommended_priority:fields.current.priority,story_points:fields.current.story_points,category:fields.current.category||''};
}
function normalize(output,fields,story){
 output=require('./grooming-decisions.cjs').reuseRecorded(output,story);
 const draft=require('./grooming-validation.cjs').output(output,{},()=>validateNormalized(structuredClone(output),fields,story));
 return {...draft,recommended_priority:fields.current.priority,story_points:fields.current.story_points,category:fields.current.category||''};
}
function publicationBase(raw){
 const original=require('./grooming-context.cjs').original(raw);
 const answers=[...raw.matchAll(/^- (.+)\n(<!-- auto-pm:clarification-answer:[^\n]+:start -->[\s\S]*?<!-- auto-pm:clarification-answer:[^\n]+:end -->)/gm)].filter(m=>!original.includes(m[2])).map(m=>'- Question: '+m[1]+'\n'+m[2]);
 const review=null;
 return original+(answers.length?'\n\n## Recorded clarification answers\n\n'+[...new Set(answers)].join('\n\n'):'')+(review?'\n\n'+require('./grooming-review.cjs').render(review):'');
}
async function collect({story,tracker}){
 evidence(story,Number.MAX_SAFE_INTEGER);
 return {regrooming:true,epic:story._links.parent?{id:Number(story._links.parent.href.split('/').pop())}:null,publication_description:publicationBase(story.description.raw),saved_sources_text:sources(story).map(s=>'- ['+s.id+': '+s.title+']('+s.url+') · revision '+s.revision).join('\n'),saved_evidence_text:story.description.raw.match(/<!-- auto-pm:evidence-packet:[a-f0-9]{64} -->/)?.[0]||'',work_package_id:story.id,subject:story.subject,description:story.description.raw,type:story._links.type.title,project:story._links.project.title,lock_version:story.lockVersion,story,fields:await require('./grooming-fields.cjs').metadata(tracker,story),sources:sources(story),issues:[],dependencyCandidates:await require('./grooming-dependencies.cjs').candidates(tracker,Number(story._links.project.href.split('/').pop())),parameters:{}};
}
async function run({story,fields,model,infer,checkCurrent}){
 infer=require('./grooming-sanitize.cjs').wrap(infer);
 await checkCurrent();
 // Fit the complete serialized request: evidence JSON is escaped again inside
 // messages, and readiness instructions must share the same input allowance.
 const format=schema(),limit=model.contextTokens-model.outputTokens-1024;
 let inputBudget=limit,prompt;
 for(;;){
  prompt=messages(story,inputBudget);
  const tokens=require('./profile-capacity.cjs').estimate({messages:prompt,format},model.capacity);
  if(tokens<=limit)break;
  inputBudget-=tokens-limit;
  if(inputBudget<=0)throw Error('Saved story and required output exceed the selected re-grooming model capacity. Story content was preserved.');
 }
 const result=await require('./grooming-activity.cjs').run({story},'regroom',()=>infer({model:model.id,stream:false,think:false,format:schema(),messages:prompt,options:{num_ctx:model.contextTokens,num_predict:model.outputTokens,temperature:0.1}}));
 await checkCurrent();
 if(result.done_reason==='length')throw Error('Re-grooming response was truncated; no result published.');
 const content=JSON.stringify(normalize(require('./grooming-validation.cjs').parse(result.message?.content??result.response),fields,story));
 return {...result,message:{role:'assistant',content},response:content,agent:'story-regrooming'};
}
async function publish(){throw Error('Use the shared grooming completion workflow for publication.');}
module.exports={rules,schema,sources,evidence,messages,normalize,publicationBase,collect,run,publish,hasDraft};
