'use strict';
const {definition,hash}=require('./catalog.cjs');
const enabled=()=>process.env.AUTO_PM_PROJECT_PROMPTS==='1'&&process.env.AUTO_PM_PROJECT_PROMPT_EXECUTION==='1'&&process.env.AUTO_PM_PROJECT_PROMPT_APPLICATION_EXECUTION==='1';
function references(value){
 const rows=new Map();
 const visit=item=>{if(Array.isArray(item))item.forEach(visit);else if(item&&typeof item==='object'){
  const id=item.evidence_id||item.id;
  if(typeof id==='string'&&(item.evidence_id||typeof item.url==='string'||/^AS-\d+$/.test(id)))rows.set(id,{id,url:item.url||item.canonical_url||null,hash:hash(item),revision:item.revision||item.updatedAt||null});
  Object.values(item).forEach(visit);
 }};visit(value);return [...rows.values()];
}
async function run(task,messages,options){
 const services=require('../services.cjs'),scope=services.promptContext(),entry=definition(options.promptKey);
 if(!scope.pool||!scope.project?.id||!scope.actor)throw Object.assign(Error('A current project and authenticated originating actor are required for this prompt.'),{status:403,code:'PROMPT_ACCESS_DENIED'});
 if(process.env.AUTO_PM_IAM_MODE==='enforce'&&!/^[a-f0-9-]{36}$/i.test(scope.actor))scope.actor=(await scope.pool.query('SELECT identity_id FROM pm_workspace.users WHERE login=$1 AND enabled AND lifecycle=$2',[scope.actor,'active'])).rows[0]?.identity_id;
 if(!scope.actor)throw Object.assign(Error('The originating project identity is no longer active.'),{status:403,code:'PROMPT_ACCESS_DENIED'});
 if(!services.hasRetainedModelBroker())throw Object.assign(Error('The retained local broker is required for project prompt execution.'),{status:503,code:'PROMPT_BROKER_REQUIRED'});
 if(options.role&&options.role!==entry.role)throw Error('Prompt/model role mismatch');
 let schema=options.schema||entry.outputSchema;
 let payload=options.payload||null,payloadFromMessages=false;
 if(!payload&&messages.length===1&&messages[0].role==='user')try{const parsed=JSON.parse(messages[0].content);if(parsed&&typeof parsed==='object'){payload=parsed;payloadFromMessages=true;}}catch{}
 schema=schema||require('./backlog-contracts.cjs').schema(entry.key,payload||{});
 if(!schema||schema.type!=='object')throw Object.assign(Error('This historical artifact lacks a protected response contract. Start it under the current artifact contract before generation.'),{status:409,code:'PROMPT_RESTART_REQUIRED'});
 const conversation=payloadFromMessages?[{role:'user',content:'Use the supplied typed payload for this task.'}]:messages;
 const refs=options.references||references(payload),version=scope.project.version;
 const collect=async()=>{
  const project=(await scope.pool.query('SELECT id,name,state,version,content,parent_project_id FROM pm_workspace.features WHERE id=$1',[scope.project.id])).rows[0];
  if(!project||project.version!==version)throw Object.assign(Error('Project inputs changed. Resume from the current saved artifact.'),{status:409,code:'PROMPT_EVIDENCE_CHANGED'});
  if(require('../reconciliation.cjs').approvedSources(project).length)await require('./planning-context.cjs').sources(project,scope.actor);
  const sharedGuidance=payload?.sharedGuidance?null:await require('../effective-guidance.cjs').loadGuidance(scope.pool,project);
  return {project:{id:project.id,name:project.name,state:project.state,version:project.version},...(sharedGuidance?{sharedGuidance}:{}),messages:conversation,payload,references:refs,responseContract:schema,task};
 };
 const checkAccess=async()=>{if(!(await scope.pool.query('SELECT pm_prompts.tester_current_access($1,$2) AS allowed',[scope.project.id,scope.actor])).rows[0]?.allowed)throw Object.assign(Error('Current project access was revoked.'),{status:403,code:'PROMPT_ACCESS_DENIED'});};
 const operation=options.operationId||'application:'+entry.key+':'+hash({project:scope.project.id,actor:scope.actor,version,task,messages,payload,refs,schema});
 const result=await require('./runtime.cjs').execute({pool:scope.pool,project:scope.project.id,key:entry.key,operation,settings:require('../runtime.cjs').current(),collect,checkAccess,manualRetry:options.manualRetry,
  infer:request=>services.retainedInference({pool:scope.pool,projectId:scope.project.id,actor:scope.actor,trigger:['project-prompt',operation,request.attempt,hash(request.messages)],role:entry.role,beforeDispatch:checkAccess,body:{model:request.model.id,...(request.model.provider==='openai_compatible'?{_modelBinding:{...request.model,model:request.model.id}}:{}),stream:false,think:false,format:request.schema,messages:request.messages,options:{num_ctx:request.model.contextTokens,num_predict:require('../output-budget.cjs').cap(request.model.outputTokens,options.maxOutputTokens),temperature:request.model.temperature}}})});
 return JSON.parse(result.message.content);
}
async function preview(pool,projectId,actor,key){
 if(key.startsWith('runner.'))return require('./runner.cjs').preview(pool,projectId,actor,key);
 const project=(await pool.query('SELECT id,name,state,version,content FROM pm_workspace.features WHERE id=$1',[projectId])).rows[0];
 if(!project)throw Object.assign(Error('Project unavailable.'),{status:403});
 if(require('../reconciliation.cjs').approvedSources(project).length)await require('./planning-context.cjs').sources(project,actor);
 const entry=definition(key),c=project.content;
 let payload,responseContract=entry.outputSchema;
 if(key.startsWith('requirements.')||key.startsWith('reconcile.')||key.startsWith('backlog.')&&key!=='backlog.decompose'){
  payload=require('./backlog-contracts.cjs').previewPayload(key,project);
  if(key==='backlog.epicMatch'){
   const epics=(await pool.query(`SELECT e.id,coalesce(e.tracker_title,e.epic_key) AS title,
    coalesce((SELECT m.proposal->>'summary' FROM pm_planning.doc_epic_map m WHERE m.epic_id=e.id ORDER BY m.updated_at DESC LIMIT 1),e.initiative_key,e.epic_key) AS summary
    FROM pm_planning.epics e WHERE e.project_id=$1 AND e.state='active' ORDER BY e.id LIMIT 100`,[projectId])).rows;
   if(!epics.length)throw Object.assign(Error('Prepare an active project Epic shortlist before qualifying Epic matching.'),{status:409});
   payload.epics=epics;
  }
  if(key==='backlog.reviewMatch'){
   const rows=(await pool.query('SELECT source_page_id,initiative_key,proposal FROM pm_planning.doc_epic_map WHERE project_id=$1 ORDER BY updated_at DESC LIMIT 100',[projectId])).rows;
   const candidates=rows.filter(r=>r.proposal?.title&&r.proposal?.summary).map(r=>({id:require('../epic-review-matching.cjs').identity(r),title:r.proposal.title,summary:r.proposal.summary}));
   if(!candidates.length)throw Object.assign(Error('Prepare project Epic review candidates before qualifying review matching.'),{status:409});
   const source=require('../reconciliation.cjs').approvedSources(project)[0];
   payload=[{key:'preview-1',title:source.title||project.name,summary:source.text,candidates}];
  }
  responseContract=responseContract||require('./backlog-contracts.cjs').schema(key,payload);
 }else if(key==='doc.architecture'){
  const state=require('../bootstrap/state.cjs'),requirements=await state.approved(pool,projectId,'requirements'),discovery=await state.approved(pool,projectId,'discovery');
  if(!requirements||!discovery)throw Object.assign(Error('Approve requirements and discovery before previewing architecture prompts.'),{status:409});
  const properties=require('../bootstrap/contracts.cjs').schemas.manifest.properties;
  payload={requirements:requirements.content,discovery:discovery.content};
  responseContract={type:'object',additionalProperties:false,required:['targetArchitecture','components','dataFlows','decisions','runtimes','databases'],properties:Object.fromEntries(['targetArchitecture','components','dataFlows','decisions','runtimes','databases'].map(k=>[k,properties[k]]))};
 }else if(key.startsWith('doc.'))({payload,responseContract}=require('../documentation.cjs').promptPreview(project,entry.role));
 else if(key==='research.web'){
  const rows=(c.researchJournal?.evidence||[]).filter(e=>e.evidence_id&&e.url).slice(0,8);
  if(!rows.length)throw Object.assign(Error('Collect authorized project research evidence before previewing the public research prompt.'),{status:409});
  payload={question:'What do the supplied public sources establish about the approved project scope?',evidence:rows};
 }else if(key.startsWith('research.page')){
  const outline=c.documentation?.outline||c.draft;
  if(!outline?.pages?.length)throw Object.assign(Error('Prepare an intake outline with a research page before previewing this prompt.'),{status:409});
  payload=require('../research.cjs').pageContext(outline,0,c.history||[],c.researchOwnerDecisions||[]);
 }else if(key==='research.publicPlan')payload={key:'thesis/overview',vision:c.draft?.goal||project.name,problem:c.draft?.problem||'',questions:c.draft?.open_questions||[],ownerDecisions:c.researchOwnerDecisions||[]};
 else if(key.startsWith('intake.'))payload={priorDraft:c.draft||null,questions:(c.draft?.open_questions||[]).filter(q=>q.status==='open')};
 else if(key==='criteria.generate'){
  const run=c.documentation,feature=Object.keys(run?.artifacts||{}).find(k=>k.startsWith('functional/features/'));
  if(!feature)throw Object.assign(Error('Prepare a feature draft before previewing acceptance criteria.'),{status:409});
  payload={feature:feature.split('/').at(-1),draft:run.artifacts[feature].at(-1).body,userFeedback:run.comments?.[feature]||''};
 }else payload={project:project.name,section:require('../reconciliation.cjs').approvedSources(project)[0]||null,already_covered:[],scope_budget:c.settings?.storyBudget};
 const messages=key.startsWith('intake.')&&c.history?.length?c.history.slice(-20).map(m=>({role:m.role,content:m.content})): [{role:'user',content:JSON.stringify(payload)}];
 return {project:{id:project.id,name:project.name,state:project.state,version:project.version},messages,payload,references:references(payload),responseContract,task:'Run the selected prompt against the current authorized project inputs and its protected response contract.'};
}
module.exports={enabled,references,run,preview};
