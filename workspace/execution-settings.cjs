const schema=require('./public/execution-settings.js');
function resolve(project={}){
 const runtime=require('./runtime.cjs').current();
 const system={...runtime.executionSettings};
 if(!system.profile){system.maxResearchCalls??=runtime.maxResearchCalls;system.researchCacheTtlDays??=runtime.researchCacheTtlDays;}
 const result=schema.expand(system,project.executionSettings);
 const selected=require('./model-bindings.cjs').selected(project,null,runtime.chatModel);
 const capacity=selected.key_id?null:require('./profile-capacity.cjs').known(selected.model,runtime.ollamaUrl,runtime);
 return capacity?require('./profile-capacity.cjs').materialize(result,capacity):result;
}
module.exports={...schema,resolve};
