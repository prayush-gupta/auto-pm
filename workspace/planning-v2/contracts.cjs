const string={type:'string',minLength:1};
const title={type:'string',minLength:1,maxLength:255};
const strings={type:'array',items:string};
const object=properties=>({type:'object',additionalProperties:false,required:Object.keys(properties),properties});
const reference=object({sectionId:string});
const references={type:'array',minItems:1,items:reference};
const uncertainty=object({issue:string,affectedItems:strings,references:{type:'array',items:reference},approvalRequired:{type:'boolean'}});
const uncertainties={type:'array',items:uncertainty};
const epic=object({title,purpose:string,scope:strings,exclusions:strings,references,storyGuidance:string,uncertainty:uncertainties});
const story=object({title,outcome:string,references,dependencies:strings,uncertainty:uncertainties});
// Optional on historical snapshots; executable validation requires criteria.
Object.assign(story.properties,{acceptanceCriteria:strings,requirementIds:strings,planningItemIds:strings,prerequisites:{type:'array',items:object({producer:string,type:{type:'string',enum:['artifact','contract','policy','integration','interface']},evidence:object({revision:string,reference:string,reason:string})})}});
const schemas={
 ...require('./work-first-contracts.cjs').schemas,
 consolidationInput:object({project:string,epics:{type:'array',minItems:1,items:object({id:string,...epic.properties,storyPlans:strings})}}),
 consolidationOutput:object({groups:{type:'array',minItems:1,items:object({title,purpose:string,memberIds:{type:'array',minItems:1,items:string},rationale:string,storyGuidance:string})},uncertainty:uncertainties}),
 epicInput:object({project:string,sections:{type:'array',minItems:1,items:object({sectionId:string,text:string})}}),
 epicOutput:object({epics:{type:'array',minItems:1,items:epic},uncertainty:uncertainties}),
 storyInput:object({project:string,epic,sections:{type:'array',items:object({sectionId:string,text:string})}}),
 storyOutput:object({stories:{type:'array',minItems:1,items:story},uncertainty:uncertainties}),
 mergeInput:object({project:string,proposals:{type:'array',items:object({epics:{type:'array',items:epic},uncertainty:uncertainties})}}),
 mergeOutput:object({epics:{type:'array',minItems:1,items:epic},uncertainty:uncertainties}),
};
function validate(schema,value,at='$'){
 if(schema.type==='object'){
  if(!value||Array.isArray(value)||typeof value!=='object')throw Error(at+' must be an object');
  for(const key of schema.required||[])if(!(key in value))throw Error(at+'.'+key+' is required');
  for(const key of Object.keys(value)){const child=schema.properties?.[key]??schema.additionalProperties;if(!child)throw Error(at+'.'+key+' is not allowed');if(child!==true)validate(child,value[key],at+'.'+key);}
 }else if(schema.type==='array'){
  if(!Array.isArray(value)||value.length<(schema.minItems||0))throw Error(at+' must be an array with sufficient entries');
  if(schema.maxItems!==undefined&&value.length>schema.maxItems)throw Error(at+' exceeds maximum entries');
  if(schema.uniqueItems&&new Set(value.map(v=>JSON.stringify(v))).size!==value.length)throw Error(at+' contains duplicate entries');
  value.forEach((v,i)=>validate(schema.items,v,at+'['+i+']'));
 }else if(typeof value!==schema.type||(schema.type==='string'&&!value.trim()))throw Error(at+' must be '+schema.type);
 if(schema.enum&&!schema.enum.includes(value))throw Error(at+' must be one of '+schema.enum.join(', '));
 if(schema.maxLength&&value.length>schema.maxLength)throw Error(at+' exceeds maximum length');
 return value;
}
module.exports={schemas,validate};
