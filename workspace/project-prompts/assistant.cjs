'use strict';
const {hash}=require('./catalog.cjs');
const enabled=()=>process.env.AUTO_PM_PROJECT_PROMPTS==='1'&&process.env.AUTO_PM_PROJECT_PROMPT_EXECUTION==='1'&&process.env.AUTO_PM_PROJECT_PROMPT_ASSISTANT_EXECUTION==='1';
async function context(pool,projectId,actor,{preview=false}={}){
 const project=(await pool.query('SELECT id,name,state,version,content FROM pm_workspace.features WHERE id=$1',[projectId])).rows[0];
 if(!project)throw Object.assign(Error('Project access was revoked.'),{status:403,code:'PROMPT_ACCESS_DENIED'});
 const c=project.content,approved=require('../reconciliation.cjs').approvedSources(project);
 let native=[],evidenceStatus='No approved source documents are available.';
 if(approved.length){native=await require('./planning-context.cjs').sources(project,actor);evidenceStatus='Approved evidence was retrieved using current native access.';}
 const messages=preview?[{role:'user',content:'What is the current approved scope and project status?'}]:(c.questions||[]).slice(-7).map(m=>({role:m.role,content:m.content,...(m.attachments?.length?{attachments:m.attachments}: {})}));
 const question=messages.filter(m=>m.role==='user').at(-1)?.content||'',terms=[...new Set(question.toLowerCase().match(/[\p{L}\p{N}]{4,}/gu)||[])],topK=c.settings?.topK??6;
 if(!Number.isSafeInteger(topK)||topK<1||topK>32)throw Error('Set the project evidence count between 1 and 32.');
 const selected=native.map(s=>({...s,score:terms.filter(term=>s.text.toLowerCase().includes(term)).length})).sort((a,b)=>b.score-a.score||a.id.localeCompare(b.id)).slice(0,topK);
 const sources=selected.map((s,index)=>({id:'S'+(index+1),documentId:s.id,title:s.title,url:require('../public-origins.cjs').resource('outline','/doc/'+s.id),revision:s.nativeRevision,hash:s.revision,excerpt:require('../grooming-context.cjs').excerpt(s.text,question),truncated:s.text.length>1200}));
 evidenceStatus+=' Selected '+sources.length+' of '+native.length+' authorized documents; excerpts are explicitly marked when shortened.';
 if(process.env.AUTO_PM_IAM_MODE==='enforce'){
  const passages=await require('../source-context.cjs').forFeature(pool,project.id)({subject:question,description:''});
  for(const passage of passages)sources.push({...passage,id:'S'+(sources.length+1),documentId:passage.sourceId});
 }
 return {project:{id:project.id,name:project.name,state:project.state,version:project.version,goal:c.draft?.goal||null},messages,sources,evidenceStatus};
}
async function answer({pool,project,actor,operation}){
 if(!require('../services.cjs').hasRetainedModelBroker())throw Object.assign(Error('The retained local model broker is required for project prompt execution.'),{status:503,code:'PROMPT_BROKER_REQUIRED'});
 if(!actor)throw Object.assign(Error('An authenticated project actor is required.'),{status:403,code:'PROMPT_ACCESS_DENIED'});
 const checkAccess=async()=>{if(!(await pool.query('SELECT pm_prompts.tester_current_access($1,$2) AS allowed',[project,actor])).rows[0]?.allowed)throw Object.assign(Error('Current project question access is required.'),{status:403,code:'PROMPT_ACCESS_DENIED'});};
 const result=await require('./runtime.cjs').execute({pool,project,key:'assistant.answer',operation,settings:require('../runtime.cjs').current(),checkAccess,collect:()=>context(pool,project,actor),
  infer:request=>require('../services.cjs').retainedInference({pool,projectId:project,actor,trigger:['project-prompt-assistant',operation,request.attempt,hash(request.messages)],role:'assistant',beforeDispatch:checkAccess,body:{model:request.model.id,...(request.model.provider==='openai_compatible'?{_modelBinding:{...request.model,model:request.model.id}}:{}),stream:false,think:false,format:request.schema,messages:request.messages,options:{num_ctx:request.model.contextTokens,num_predict:request.model.outputTokens,temperature:request.model.temperature}}})});
 const output=JSON.parse(result.message.content),current=await context(pool,project,actor);
 return {content:output.answer,sources:current.sources.filter(s=>output.citations.includes(s.id))};
}
module.exports={enabled,context,answer};
