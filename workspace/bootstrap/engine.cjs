'use strict';
const state=require('./state.cjs'),contracts=require('./contracts.cjs'),architecture=require('./architecture.cjs');
const {fetch}=require('../http-client.cjs');
const {hash}=require('../planning-modes.cjs');
async function runner(path,body){
 const settings=require('../runtime.cjs').current();
 if(!settings.runnerToken)throw Error('Bind the existing Runner before Bootstrap inspection');
 const budgets=require('../request-budgets.cjs'),budget=path==='validate'?budgets.foundation.minAttemptMs:budgets.foundation.controlMs;
 const response=await fetch(settings.runnerUrl+'/v1/foundation/'+path,{method:'POST',redirect:'error',headers:{'Content-Type':'application/json',Authorization:'Bearer '+settings.runnerToken,...require('../tracing.cjs').headers()},body:JSON.stringify(body),timeoutMs:budget,idleTimeoutMs:budget,signal:require("./../timeout-policy.cjs").signal("workspace.bootstrap.engine.request.1",budget)});
 return require('../runner-response.cjs').read(response,path);
}
async function executeInternal(pool,projectId,actor,operationId,input,blockers,adapters={}){
 const {runId}=input,db=await pool.connect();let stage=input.stage,attempt;
 const guarded=fn=>adapters.beforeSave?require('../planning-modes.cjs').transaction(db,async()=>{await adapters.beforeSave(db);return fn();}):fn();
 try{
  const locked=(await db.query('SELECT pg_try_advisory_lock(hashtext($1)) AS ok',['bootstrap-run:'+runId])).rows[0].ok;
  if(!locked)throw Error('Bootstrap stage is already executing');
  const p=(await db.query('SELECT * FROM pm_workspace.features WHERE id=$1',[projectId])).rows[0];
  const run=(await db.query('SELECT * FROM pm_planning.bootstrap_runs WHERE id=$1 AND project_id=$2',[runId,projectId])).rows[0];
  if(!p||!run)throw Error('Unknown project Bootstrap run');
  if(!input.resumeAttempt){
   const previous=(await db.query('SELECT DISTINCT ON (stage) id,stage,status FROM pm_planning.bootstrap_attempts WHERE run_id=$1 ORDER BY stage,attempt DESC',[runId])).rows;
   let missing;
   for(const name of state.stages.slice(0,state.stages.indexOf(stage))){const prior=previous.find(a=>a.stage===name);if(prior?.status!=='approved'){missing=name;break;}try{await state.fresh(db,projectId,prior.id);}catch{missing=name;break;}}
   if(missing)stage=missing;
  }
  if(stage!=='discovery'&&!p.content.outlineCollection?.id){
   await require('../outline-collections.cjs').ensureCollection(db,p,require('../journey.cjs').save);
  }
  const dependencies=[];
  const keys=['discovery','requirements','stack-manifest','development-plan','epic-plan'].slice(0,state.stages.indexOf(stage));
  for(const key of keys){const a=await state.approved(db,projectId,key);if(a)dependencies.push(a);}
  if(stage==='architecture'&&state.unresolved(dependencies.find(a=>a.logical_id==='requirements')?.content).length)throw Error('Clarify the approved requirements before designing architecture');
  const corrective=input.reconFollowupId?await require('./reconciliation.cjs').correction(db,projectId,input.reconFollowupId):null;
  const patternProject=dependencies.find(a=>a.logical_id==='discovery')?.content.mode==='greenfield'||!!p.content.bootstrap?.approvedArtifacts?.['stack-manifest']?.content?.patternBinding;
  const patternPins=stage==='architecture'&&patternProject?require('./patterns.cjs').load():null;
  attempt=await state.attempt(pool,projectId,runId,stage,operationId,{intake:run.input_hash,dependencies:dependencies.map(a=>a.id),...(patternPins?{patternPins:{catalogHash:patternPins.catalogHash,scoringHash:patternPins.scoringHash}}:{}),...(corrective?{reconFollowupId:input.reconFollowupId}:{})},input.resumeAttempt);
  if(corrective&&stage==='architecture'){
   attempt.feedback={decision:'reject',reason:corrective.notes,scope:corrective.bootstrapReview.scope};
   attempt.progress={...attempt.progress,reconFollowupId:input.reconFollowupId};
   await guarded(()=>db.query('UPDATE pm_planning.bootstrap_attempts SET feedback=$2,progress=$3 WHERE id=$1',[attempt.id,attempt.feedback,attempt.progress]));
  }
  if(['approved','awaiting_approval'].includes(attempt.status))return state.candidate(db,projectId,attempt.id);
  await state.fresh(db,projectId,attempt.id);
  if(attempt.progress?.questions?.length){
   const answers=(await db.query("SELECT q.id,q.question,a.content FROM pm_planning.blocker_questions q JOIN pm_planning.blocker_answers a ON a.question_id=q.id JOIN pm_planning.blocker_publications bp ON bp.answer_id=a.id WHERE q.project_id=$1 AND q.id=ANY($2::uuid[]) AND q.state='published' AND a.state='approved' AND bp.state='published'",[projectId,attempt.progress.questions])).rows;
   if(new Set(answers.map(a=>a.id)).size!==attempt.progress.questions.length)throw Error('Bootstrap still has unresolved or unpublished questions');
   input={...input,confirmedAnswers:answers};
  }
  await guarded(()=>db.query("UPDATE pm_planning.bootstrap_attempts SET status='running',error=NULL WHERE id=$1",[attempt.id]));
  const get=key=>{const a=dependencies.find(a=>a.logical_id===key);if(!a)throw Error('Missing approved artifact: '+key);return a;};
  const put=(key,content,refs=[])=>state.artifact(pool,projectId,attempt.id,key,content,refs,adapters.beforeSave);
  const existing=(await state.candidate(db,projectId,attempt.id)).artifacts;
  if(['discovery','requirements','architecture','development_plan'].includes(stage)){
   let context=existing.find(a=>a.logical_id==='planning-context');
   const retrieval=require('../source-context.cjs').forFeature(db,p.id,adapters.sourceContext);
   if(!context&&p.parent_project_id){
    const guidance=await require('../effective-guidance.cjs').loadGuidance(db,p,{localDetail:run.intake.objectives||'',budget:3000});
    const hits=await retrieval({subject:p.name,description:run.intake.brief});
    const retained=hits.slice(0,3).map(hit=>({...hit,excerpt:hit.excerpt.slice(0,800)}));
    const ux=['architecture','development_plan'].includes(stage)?require('./planning-ux.cjs').current(p):null;
    context=await put('planning-context',{guidance,retained,...(ux?{ux}:{})});
   }
   if(context){
    await retrieval.assertActive(context.content.retained);
    p.sharedGuidance=context.content.guidance;
    p.retainedPlanningContext=context.content.retained;
    p.approvedPlanningUx=context.content.ux;
    if(p.parent_project_id&&!run.intake.useSharedFoundation){
     const baseline=await require('../project-foundation/runtime.cjs').planning(db,p);
     p.projectFoundation=baseline;
     p.planningFoundationScope={baseline,instruction:'Inherit the Project architecture and stable capability IDs. Separate reusable technical work from Feature business logic. Preserve unverified dependencies without assuming implementation.'};
    }
   }
  }
  if(run.intake.useSharedFoundation)p.planningFoundationScope=
   'Shared implementation belongs to the selected producer. Scope Foundation requirements to this Feature’s local implementation. Shared needs outside that scope remain prerequisites and must never be marked present-verified without evidence. Record conflicts as uncertainties for review.';
  const feedbackPending=attempt.feedback?.decision==='reject'&&attempt.progress?.feedbackApplied!==hash(attempt.feedback);
  const progress=(phase,message,counts)=>require('./progress.cjs').report(pool,p,attempt,phase,message,counts);
  if(stage==='discovery')await progress('repository','Preparing the project repository');
  await require('./repository.cjs').ensure(db,p,adapters.runner);
  if(stage==='discovery'){
   let inventory={mode:'greenfield',files:[],limitations:['No repository configured; runtime capabilities remain unknown']};
   const repositoryId=p.content.settings?.repositoryId;
   await progress('repository','Inspecting repository files and the current revision');
   if(repositoryId)inventory={...(await (adapters.runner||runner)('discovery',{repository_id:repositoryId})),mode:p.content.settings?.repositoryManaged?'greenfield':'brownfield'};
   if(run.intake.automation==='document-driven')inventory.documentation=await require('./source-documents.cjs').snapshot(pool,p,attempt,adapters.ask,adapters.outline);
   await progress('retrieval','Finding approved project requirements and supporting evidence',{files:inventory.files.length});
   inventory.approvedSources=require('../reconciliation.cjs').approvedSources(p).map(s=>({id:s.id,title:s.title,revision:hash(s.text),text:s.text.slice(0,5000)}));
   inventory.retrieved=await require('./retrieval.cjs').retrieve(db,p,run.intake.brief);
   const discovered=await require('./discovery.cjs').assess(pool,p,attempt,run.intake,inventory,adapters.ask);
   await progress('saving','Saving the project understanding and supporting evidence');
   await put('discovery',discovered,inventory.documentation?[inventory.documentation.sourceArtifactId]:[]);
   await progress('complete','Project understanding saved');
  }else if(stage==='requirements'){
   if(feedbackPending||!existing.some(a=>a.logical_id==='requirements')){
    const result=await require('./requirements.cjs').generate(pool,p,attempt,run,get('discovery'),input,patternProject,adapters.ask);
    if(result.questions.length){const ids=await blockers.registerProject(projectId,result.questions,actor);await guarded(()=>db.query("UPDATE pm_planning.bootstrap_attempts SET status='blocked',progress=progress||jsonb_build_object('questions',$2::jsonb) WHERE id=$1",[attempt.id,JSON.stringify(ids)]));return {attemptId:attempt.id,status:'blocked',questions:ids};}
    await put('requirements',result.requirements,[get('discovery').id]);
   }
  }else if(stage==='architecture'){
   let manifest=feedbackPending&&attempt.feedback.scope!=='documentation'?null:existing.find(a=>a.logical_id==='stack-manifest');
   if(!manifest)manifest=await architecture.generate(pool,p,attempt,get('requirements'),get('discovery'),adapters.ask);
   if(feedbackPending||!existing.some(a=>a.logical_id==='foundation-documentation'&&a.content.rendererVersion===require('./documents.cjs').rendererVersion&&a.content.manifestHash===hash(manifest.content))){
    const docs=await require('./documents.cjs').render(manifest.content);
    if(p.projectFoundation){
     const impact=require('../project-foundation/impact.cjs');
     docs.pages['Foundation Impact']=impact.markdown(impact.fromManifest(p,manifest.content));
    }
    const c=await state.candidate(db,projectId,attempt.id),snapshot=c.artifacts.find(a=>a.logical_id==='architecture-pattern-inputs'),recommendation=c.artifacts.find(a=>a.logical_id==='architecture-pattern-recommendation');
    if(snapshot){docs.pages['Architecture Pattern Catalog']='Read-only repository catalog snapshot. Catalog '+snapshot.content.catalog.catalogVersion+'; hash '+snapshot.content.catalogHash+'\n\n```json\n'+JSON.stringify(snapshot.content.catalog,null,2)+'\n```';docs.pages['Architecture Recommendation']='Review and approve in auto-pm.\n\n```json\n'+JSON.stringify(recommendation.content,null,2)+'\n```';}
    await put('foundation-documentation',docs,[manifest.id,...(snapshot?[snapshot.id,recommendation.id]:[])]);
   }
  }else if(stage==='development_plan'){
   const manifest=get('stack-manifest');
   if(run.intake.useSharedFoundation){
    const shared=require('../shared-foundation.cjs');
    const prior=existing.find(a=>a.logical_id==='shared-foundation-prerequisite');
    if(prior)await shared.assertSelection(db,p.id,prior.content);
    else await put('shared-foundation-prerequisite',await shared.pin(db,p.id),[manifest.id]);
   }
   if(feedbackPending||!existing.some(a=>a.logical_id==='development-plan')){
    await require('./development-plan.cjs').generate(pool,p,attempt,get('requirements'),manifest,get('discovery'),adapters.ask);
   }
  }else if(stage==='epic_planning'){
   if(feedbackPending||!existing.some(a=>a.logical_id==='epic-plan')){
    const planned=await require('../planning-v2/engine.cjs').startBootstrap(db,projectId,get('development-plan'),get('stack-manifest'),adapters.infer,feedbackPending?{...attempt.feedback,attemptId:attempt.id,revision:existing.find(a=>a.logical_id==='epic-plan')?.content.revision}:null,adapters.outline);
    await put('epic-plan',{proposalId:planned.id,revision:planned.revision,kind:'initiative-inventory',initiatives:planned.output.epics},[get('development-plan').id,get('stack-manifest').id]);
   }
  }else if(stage==='foundation_exit'){
   if(p.content.foundationExecution)throw Error('Use the approved Foundation execution candidate lifecycle for validation; legacy Foundation exit is disabled');
   const manifest=get('stack-manifest');
   const evidence=await (adapters.runner||runner)('validate',{project_id:projectId,manifest_id:manifest.id,commit:input.commit||p.content.settings?.baseSha});
   await put('foundation-validation',evidence,[manifest.id]);
   if(!evidence.passed)throw Error('Mandatory Foundation validation failed; evidence retained');
   await require('./readiness.cjs').complete(pool,projectId,manifest,evidence,actor,undefined,adapters.tracker);
  }
  await state.fresh(db,projectId,attempt.id);
  const status=['discovery','foundation_exit'].includes(stage)?'approved':'awaiting_approval';
  await guarded(()=>db.query("UPDATE pm_planning.bootstrap_attempts SET status=$2,progress=progress||jsonb_build_object('feedbackApplied',$3::text) WHERE id=$1",[attempt.id,status,hash(attempt.feedback||null)]));
  return state.candidate(db,projectId,attempt.id);
 }catch(error){if(attempt&&error.code!=='EXECUTION_SUPERSEDED')await guarded(()=>db.query("UPDATE pm_planning.bootstrap_attempts SET status=CASE WHEN status='blocked' THEN status ELSE 'failed' END,error=$2 WHERE id=$1 AND status NOT IN ('approved','awaiting_approval')",[attempt.id,{message:error.message.slice(0,2000)}]));throw error;}
 finally{await db.query('SELECT pg_advisory_unlock(hashtext($1))',['bootstrap-run:'+runId]).catch(()=>{});db.release();}
}
function execute(pool,projectId,actor,operationId,input,blockers,adapters={}){return require('../services.cjs').usingPromptActor(actor,()=>require('./ownership-context.cjs').run({beforeSave:adapters.beforeSave,reviewNext:!!input.resumeAttempt&&input.resumeAttempt===input.reviewAttempt},()=>executeInternal(pool,projectId,actor,operationId,input,blockers,adapters)));}
module.exports={execute,runner};
