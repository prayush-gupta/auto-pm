'use strict';
// Explicit operation catalogue. Unmapped paths/actions never inherit a role grant.
const ACTIONS=Object.freeze({
 prototypepreview:'content.view',uxdeliverydesign:'documents.generate',uxdeliverydecisions:'documents.edit',uxdeliverystory:'plans.edit',uxdeliveryimport:'documents.edit',uxdeliveryapprove:'approval.decide',uxdeliveryfile:'content.view',uxdeliverysnapshot:'documents.edit',uxdeliverystorybook:'documents.edit',uxdeliverypenpot:'documents.edit',uxdeliverypenpotinspect:'integrations.manage',uxdeliverypenpotconfig:'integrations.manage',uxdeliveryevidence:'qa.execute',
 reset:'requirements.edit',restore:'requirements.edit',resume:'documents.generate',clarify:'clarification.functional.answer',intakesettings:'project.configure',
 adddocumentationpage:'documents.edit',editdocumentationpage:'documents.edit',generatedocumentationpage:'documents.generate',publishdocumentationpage:'artifacts.publish',
 refreshdocumentation:'documents.generate',reviewdocumentationrefresh:'approval.decide',editartifact:'documents.edit',diagramdecision:'approval.decide',diagramtype:'documents.edit',
 feedback:'requirements.edit',assumption:'requirements.edit',gate1:'approval.decide','integration-run-result':'execution.output',gate2:'approval.decide',merge:'plans.edit',
 proposal:'approval.decide',propose:'plans.edit',authorize:'approval.decide',resumejob:'execution.control',executorblocker:'clarification.functional.answer',publishexecutor:'artifacts.publish',cancelexecutor:'execution.control',canceljob:'execution.control',setuptask:'execution.functional.start',evidence:'documents.edit',ask:'requirements.edit',
 message:'requirements.edit',researchoutline:'requirements.generate',finalize:'requirements.edit',editoutline:'requirements.edit',
 setup:'documents.generate',generate:'documents.generate',document:'documents.edit',editdocument:'documents.edit',
 publish:'artifacts.publish',export:'artifacts.publish',push:'artifacts.publish',syncdocumentation:'artifacts.publish',
 gate:'approval.decide',approve:'approval.decide',review:'reviews.view',answer:'clarification.functional.answer',queueartifactanswer:'clarification.functional.answer',
 rename:'project.configure',archive:'project.configure',unarchive:'project.configure',settings:'project.configure',modelsettings:'project.configure',credentials:'integrations.manage',packages:'project.configure',
 diagramprepare:'documents.generate',diagrampreview:'content.view',diagramreview:'approval.decide',diagramapply:'artifacts.publish',
 fullwidthoutline:'documents.edit',reconpreview:'content.view',reconcile:'project.configure',
 'planning-setup':'project.configure','adoption-preview':'content.view','mode-transition':'project.configure',
 'active-epic-structure':'content.view','planning-progress':'execution.summary','n8n-operation':'execution.summary',
 'execution-context':'execution.output','delivery-queue':'execution.output','foundation-execution':'development.execute','grooming-resume':'execution.functional.start','grooming-retry':'execution.functional.start',
 'inference-operation':'execution.functional.start','planning-delivery':'artifacts.publish',
 'saved-epic-structure':'content.view','epic-merge-history':'content.view','sync-epic-structure':'plans.edit',
 'decide-epic-merge':'plans.edit','preview-epic-cleanup':'content.view','execute-epic-cleanup':'plans.edit',
 'approve-epic-structure':'approval.decide','preview-epic-structure':'content.view','sync-requirements':'requirements.generate',
 'sync-epic-registry':'plans.edit','epic-proposals':'content.view','epic-draft-batch':'execution.functional.start',
 'epic-draft-status':'execution.summary','epic-scan-sources':'execution.functional.start','clear-epic-reviews':'plans.edit',
 'record-epic-scan':'plans.edit','classify-epics':'execution.functional.start','clarify-epic':'clarification.functional.answer',
 'decide-epic':'plans.edit','deliver-epic':'artifacts.publish','approve-epic':'approval.decide','generate-plan':'execution.functional.start',
 'story-changes':'content.view','propose-change':'plans.edit','decide-change':'plans.edit','withdraw-change':'plans.edit',
 'deliver-effect':'artifacts.publish','refresh-development-plan':'documents.generate','refresh-tracker-revisions':'plans.edit',
 'reconcile-legacy':'project.configure',recon:'content.view','audit-review':'plans.edit','recon-decision':'plans.edit','recon-followups':'content.view',
 'review-recon-followup':'approval.decide'
});
function classify(method,url,body={}){
 const path=url.pathname;
 if(path.startsWith('/api/internal/')||path.startsWith('/api/runner-'))return {gateway:true};
 const project=path.match(/^\/api\/features\/([0-9a-f-]{36})(?:\/(.*))?$/i);
 if(project){
  const projectId=project[1],tail=project[2]||'';
  if(!tail)return {projectId,operation:method==='GET'?'content.view':null};
  if(tail==='prototypeplayer')return {projectId,operation:method==='GET'?'content.view':null};
  if(tail==='changes')return {projectId,operation:method==='GET'?'content.view':method==='POST'?(body.action==='approve'?'approval.decide':'plans.edit'):null};
  if(tail==='research')return {projectId,operation:method==='GET'?'content.view':method==='POST'?
   ({approve:'approval.decide',publish:'artifacts.publish',document:'approval.decide',story:'plans.edit',epic:'plans.edit',blocker:'clarification.functional.answer'}[body.action]||'requirements.edit'):null};
  if(tail==='integrations')return {projectId,integrationManager:true,operation:method==='GET'?'content.view':method==='POST'?'integrations.manage':null,userScoped:true};
  if(tail==='model-retries')return {projectId,operation:['GET','POST'].includes(method)?'project.configure':null,resourceKind:'project-content',resourceId:projectId};
  if(tail==='modeltest')return {projectId,operation:method==='POST'?'execution.functional.start':null,resourceKind:'project-content',resourceId:projectId};
  if(tail==='apikeys')return {projectId,operation:method==='GET'?'content.view':method==='POST'?'project.configure':null,resourceKind:'project-content',resourceId:projectId};
  if(tail==='model-context'||tail.startsWith('model-context/'))return {projectId,operation:method==='GET'?'content.view':(/\/(?:(?:epic-)?apply|edit)$/.test(tail))?'documents.edit':(/\/(?:epic-)?confirm$/.test(tail))?'documents.edit':(/\/(?:epic-)?refresh$/.test(tail))?'documents.generate':tail.endsWith('/queue')?'plans.edit':tail.endsWith('/epic-observe')?'content.view':null,resourceKind:'project-content',resourceId:projectId};
  if(tail==='prompts'||tail.startsWith('prompts/'))return {projectId,operation:method==='GET'||/\/(test|preview)$/.test(tail)?'content.view':'project.configure',resourceKind:'project-prompts',resourceId:projectId};
  if(['snapshots','activity','dashboard-stream','management-tasks'].includes(tail))return {projectId,operation:method==='GET'?'content.view':null};
  if(tail==='execution-control')return {projectId,operation:method==='GET'?'execution.summary':'execution.control',resourceKind:'execution',resourceId:body.executionId||projectId};
  if(tail==='reports'||tail.startsWith('reports/'))return {projectId,operation:'reporting.use',resourceKind:'project-content',resourceId:projectId};
  if(tail.startsWith('live-desk/')){
   const part=tail.slice(10),summary=['summary','status','history','activity'].includes(part);
   const operation=method==='GET'?(summary?'execution.summary':'execution.output'):
    part==='commands'?(['approve','reject','request_changes'].includes(body.kind)?'approval.decide':body.kind==='answer'?'clarification.functional.answer':'execution.control'):
    part==='auto-mode'?'project.configure':part==='retry-application'?'execution.control':null;
   return {projectId,operation,resourceKind:operation==='approval.decide'?'artifact':'execution',resourceId:body.artifactId||body.action_id||url.searchParams.get('activity')||projectId};
  }
  if(tail.startsWith('bootstrap')){
   const action=tail.split('/')[1];
   const operation=method==='GET'?'content.view':action==='review'?'approval.decide':action==='answer'?'clarification.functional.answer':action==='publish'?'artifacts.publish':action==='reset'||action==='delegate'||action==='override'?'project.configure':'execution.functional.start';
   return {projectId,operation,resourceKind:'bootstrap',resourceId:body.attemptId||body.artifactId||body.id||projectId};
  }
  if(tail==='story-splits'||tail==='story-splits/preview'||tail==='story-splits/decide')return {projectId,operation:method==='GET'&&tail==='story-splits'?'content.view':method==='POST'&&tail==='story-splits/preview'?'execution.functional.start':method==='POST'&&tail==='story-splits/decide'?'approval.decide':null,resourceKind:'project-content',resourceId:body.id||projectId};
  if(tail==='blockers'||tail.startsWith('blockers/'))return {projectId,operation:method==='GET'?'content.view':/\/(approve|decide|review-hold)$/.test(tail)?'approval.decide':tail.endsWith('/publish')?'artifacts.publish':tail.endsWith('/apply-answers')?'plans.edit':tail.endsWith('/generate')?'requirements.generate':'clarification.functional.answer',resourceKind:'clarification',resourceId:body.questionId||body.answerId||projectId};
  const action=tail.split('/')[0],operation=action==='ask'&&body.research?.action==='approve'?'approval.decide':
   action==='ask'&&body.research?.action==='publish'?'artifacts.publish':ACTIONS[action];
  return {projectId,operation,resourceKind:'project-content',resourceId:body.artifactId||body.key||body.id||projectId};
 }
 if(path==='/api/settings/apikeys')return {operation:'integrations.manage',userScoped:true};
 if(path==='/api/settings'||path.startsWith('/api/settings/'))return {operation:'integrations.manage',readOnly:method==='GET'&&path==='/api/settings',legacyAdministration:method!=='GET'&&(['user','disable'].includes(body.action)||path==='/api/settings/users')};
 if(path==='/api/models')return {operation:'integrations.manage'};
 if(path==='/api/ask'||path==='/api/rag')return {projectId:body.projectId||url.searchParams.get('project'),operation:method==='GET'?'content.view':'execution.functional.start'};
 if(path==='/api/snapshots')return {operation:'integrations.manage'};
 if(path==='/api/prompts'||path.startsWith('/api/prompts/'))return {operation:'workflows.manage'};
 const planning=path.match(/^\/api\/planning\/([0-9a-f-]{36})\/([0-9a-f-]{36})(?:\/(approve))?$/i);
 if(planning)return {projectId:planning[1],operation:method==='GET'?'content.view':planning[3]==='approve'?'approval.decide':null};
 const run=path.match(/^\/api\/runs\/([0-9a-f-]{36})(?:\/([a-z-]+))?$/i);
 if(run)return {runId:run[1],operation:method==='GET'?'content.view':['approve','review','approve-all-stories'].includes(run[2])?'approval.decide':run[2]==='publish'?'artifacts.publish':run[2]==='preview'?'content.view':['edit','revise','resolve-amendment'].includes(run[2])?'plans.edit':'execution.functional.start',resourceKind:'planning-run',resourceId:run[1]};
 if(path==='/api/runs')return {projectId:body.project||url.searchParams.get('project'),operation:method==='GET'?'content.view':'execution.functional.start'};
 return {operation:null};
}
module.exports={ACTIONS,classify};
