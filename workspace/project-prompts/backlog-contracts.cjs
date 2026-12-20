'use strict';
const text={type:'string',minLength:1},strings={type:'array',items:text};
const object=properties=>({type:'object',required:Object.keys(properties),additionalProperties:false,properties});
const classification={enum:['EQUIVALENT','CLARIFICATION','MODIFICATION','PARTIAL_OVERLAP','NEW']};
function schema(key,payload={}){
 switch(key){
 case 'backlog.discover':return object({initiatives:{type:'array',maxItems:20,items:object({title:text,passage:{type:'integer',minimum:1,maximum:Math.max(1,payload.passages?.length||1)},planLink:{enum:[null,...(payload.developmentPlanLinks||[]).map(p=>p.number)]}})}});
 case 'backlog.classify':return object({candidates:{type:'array',minItems:payload.initiatives?.length||0,maxItems:payload.initiatives?.length||0,items:object({key:{enum:(payload.initiatives||[]).map(i=>i.key)},title:text,summary:text,evidence:text,classification:{enum:['new_development','existing_development','documentation_only','unclear']},confidence:{type:'number',minimum:0,maximum:1}})}});
 case 'backlog.epicMatch':return object({epicId:{enum:[null,...(payload.epics||[]).map(e=>e.id)]},reason:text});
 case 'backlog.assessPlan':return object({questions:{type:'array',maxItems:5,items:text},markdown:{type:'string'},...(payload.assumptionQuestions?.length?{assumptions:{...strings,minItems:payload.assumptionQuestions.length,maxItems:payload.assumptionQuestions.length}}:{})});
 case 'backlog.assumptions':return object({assumptions:{...strings,minItems:payload.assumptionQuestions?.length||0,maxItems:payload.assumptionQuestions?.length||0}});
 case 'backlog.reviewMatch':return object({matches:{type:'array',maxItems:payload.length||0,items:object({key:{enum:(Array.isArray(payload)?payload:[]).map(p=>p.key)},reviewId:{enum:(Array.isArray(payload)?payload:[]).flatMap(p=>p.candidates.map(c=>c.id))}})}});
 case 'requirements.compare':return object({classification,reason:text});
 case 'requirements.compareBatch':return object({matches:{type:'array',minItems:payload.length||0,maxItems:payload.length||0,items:object({id:{enum:(Array.isArray(payload)?payload:[]).map(p=>p.id)},classification})}});
 case 'reconcile.extract':return require('../reconciliation.cjs').factSchema;
 case 'backlog.storyPlan':return require('../planning-slice.cjs').storyBatchSchema(payload.source||{id:'source-1'},payload.previous||[]);
 default:return null;
 }
}
function previewPayload(key,project){
 const sources=require('../reconciliation.cjs').approvedSources(project),source=sources[0];
 if(!source?.text)throw Object.assign(Error('Approve project source documentation before previewing this prompt.'),{status:409});
 const passages=source.text.split(/\r?\n/).map(text=>text.trim()).filter(Boolean).slice(0,100).map((text,index)=>({number:index+1,text}));
 const incoming={text:passages[0].text,sourceId:source.id};
 switch(key){
 case 'backlog.discover':return {passages,developmentPlanLinks:[]};
 case 'backlog.classify':return {text:source.text,initiatives:[{key:'preview-1',title:source.title||project.name,evidence:passages[0].text}]};
 case 'backlog.epicMatch':return {candidate:incoming,epics:[]};
 case 'backlog.reviewMatch':return [];
 case 'requirements.compare':return {incoming,candidate:incoming,existingSource:source};
 case 'requirements.compareBatch':return [{id:'1',incoming,candidate:incoming,continuity:true}];
 case 'reconcile.extract':return {text:source.text};
 case 'reconcile.compare':return [passages[0].text,passages[0].text];
 case 'backlog.storyPlan':return {source,text:source.text,previous:[],requirements:[],feedback:''};
 default:return {title:source.title||project.name,source:source.text,questions:[],answers:[],assumptionQuestions:[]};
 }
}
module.exports={schema,previewPayload};
