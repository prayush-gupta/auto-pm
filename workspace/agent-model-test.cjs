'use strict';
// Connectivity only. Project data, caller prompts/options and prompt test suites
// are deliberately not inputs to this function.
async function run({broker,pool,project,agent,selection,checkAccess}){
 const {roles,normalizeAssignments,validateAssignmentKeys}=require('./agent-models.cjs');
 if(!broker)throw Error('Enable the Workspace model broker to test models.');
 if(!Object.hasOwn(roles,agent))throw Error('Choose an agent.');
 const value=normalizeAssignments({[agent]:selection})[agent];
 if(!value)throw Error('Enter a model name.');
 const choice=require('./model-bindings.cjs').assignment(value);
 await checkAccess();await validateAssignmentKeys(pool,project,{[agent]:choice});
 const started=performance.now();
 // Hosted reasoning models spend output tokens on reasoning before visible text.
 const result=await broker('chat',{model:choice.model,stream:false,options:{num_predict:choice.key_id?1024:16},messages:[{role:'user',content:'Reply with the single word OK.'}]},{role:agent,projectId:project,isTest:true,testAssignment:choice,beforeDispatch:checkAccess});
 return {model:result.model,latency_ms:Math.round(performance.now()-started)};
}
module.exports={run};
