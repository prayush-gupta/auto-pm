// Shared local Workspace bridge for scoped operator, Epic and technical-task inference.
// No provider connection or inference fallback exists in these clients.
const {fetch}=require('./http-client.cjs');
const {inferenceMs}=require('./request-budgets.cjs');
async function call(action,body){
 const endpoint=new URL(process.env.WORKSPACE_INFERENCE_URL||'http://host.docker.internal:8780');
 if(!['http:','https:'].includes(endpoint.protocol)||!['localhost','127.0.0.1','host.docker.internal'].includes(endpoint.hostname)||endpoint.username||endpoint.password||endpoint.pathname!=='/'||!process.env.WORKSPACE_BRIDGE_KEY)throw Error('Configure the existing local Workspace broker bridge');
 const response=await fetch(new URL('/api/internal/'+action,endpoint),{method:'POST',redirect:'error',headers:{'Content-Type':'application/json','X-AutoPM-Key':process.env.WORKSPACE_BRIDGE_KEY},body:JSON.stringify(body),timeoutMs:inferenceMs,idleTimeoutMs:inferenceMs});
 const result=await response.json();if(!response.ok)throw Object.assign(Error(result.error||'Workspace grooming broker failed'),{code:result.code||result.disposition,status:response.status,noRetry:result.noRetry===true,providerError:result.noRetry===true});return result;
}
const identity=context=>({project_id:Number(context.story._links.project.href.split('/').pop()),work_package_id:context.work_package_id,lock_version:context.lock_version});
const request=(context,purpose,body)=>call('grooming-inference',{...identity(context),purpose,body:require('./grooming-sanitize.cjs').request(body),...(context.parameters?{parameters:context.parameters}:{})});
const context=options=>call('grooming-context',{project_id:options.projectId,work_package_id:options.workPackageId,lock_version:options.expectedVersion,parameters:options.parameters||{}});
// Replays belong to one tracker revision. An explicit retry creates a new revision,
// even when its model input is unchanged after an infrastructure failure.
const trigger=(purpose,storyId,lockVersion,body)=>['scoped-grooming',purpose,storyId,lockVersion,require('./planning-modes.cjs').hash(body)];
module.exports={call,identity,request,context,trigger};
