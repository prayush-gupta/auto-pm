const text={type:'string',minLength:1,maxLength:600};
const list={type:'array',maxItems:6,items:text};
const properties={
  user_story:{type:'object',additionalProperties:false,required:['as_a','i_want','so_that'],
    properties:{as_a:text,i_want:text,so_that:text}},
  business_rationale:text,acceptance_criteria:list,dependencies:list,technical_considerations:list,
  ambiguities:list,critical_ambiguities:list,risks:list,recommended_priority:{enum:['Low','Normal','High','Immediate']},
  story_points:{anyOf:[{type:'integer',minimum:1},{type:'null'}]},
  ready_for_development:{type:'boolean'},readiness_reason:text,
  blocking_questions:{type:'array',maxItems:30,items:{type:'object',additionalProperties:false,required:['question','reason','requirement','scope','documentation_references'],properties:{question:text,reason:text,requirement:text,scope:{type:'object',additionalProperties:{type:'string'}},documentation_references:{type:'array',items:text}}}},
  category:text,
  dependency_links:{type:'array',maxItems:12,items:{type:'object',additionalProperties:false,required:['work_package_id','reason'],properties:{work_package_id:{type:'integer',minimum:1},reason:{type:'string',minLength:1,maxLength:1500}}}},
};
const schema=require('./grooming-input.cjs').schema({type:'object',additionalProperties:false,required:Object.keys(properties).filter(k=>k!=='critical_ambiguities'),properties});
function schemaForFields(fields){
 const result=JSON.parse(JSON.stringify(schema));
 const names=(fields.categories||[]).map(c=>c.name);
 result.properties.category={enum:names.length?names:['']};
 result.properties.story_points={enum:[null,1,2,3,5,8,13]};
 return require('./grooming-input.cjs').schema(result);
}
module.exports={schema,schemaForFields};
