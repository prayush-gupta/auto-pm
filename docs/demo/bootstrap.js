'use strict';
window.foundationStages=Object.freeze(['discovery','requirements','architecture','development_plan','epic_planning']);
window.foundationReadinessState=function(run){
 const owner=(run.attempts||[]).filter(a=>a.stage==='epic_planning'&&!a.superseded).sort((a,b)=>b.attempt-a.attempt)[0];
 if(owner?.error?.reset)return null;
 return owner?.progress?.deliveryReadiness||run.operations?.find(o=>o.state==='succeeded'&&o.result?.continuation?.status==='foundation_execution')?.result.continuation||null;
};
window.foundationReadinessResults=function(run,project,esc){
 const readiness=window.foundationReadinessState(run),pending=readiness?.pendingWorkPackages||[];
 if(!pending.length||run.lifecycle==='active')return '';
 const known=new Map(Object.values(project.content?.items||{}).map(item=>[String(item.id),item.title]));
 return '<div class="foundationReadinessBlockers" role="status"><h4>Implementation and QA are incomplete</h4><p>'+pending.length+' Foundation work packages were open at the last check. Readiness validation cannot start until these are completed.</p><a href="#feature/'+esc(project.id)+'/execution">Open implementation &amp; QA</a><details><summary>Outstanding work packages ('+pending.length+')</summary><ul>'+pending.map(id=>'<li>#'+esc(id)+(known.get(String(id))?' · '+esc(known.get(String(id))):'')+'</li>').join('')+'</ul></details>'+(readiness.checkedAt?'<p>Last readiness check: '+esc(new Date(readiness.checkedAt).toLocaleString())+'</p>':'')+'</div>';
};
window.foundationStopped=function(run){
 if(run.operations?.some(o=>['queued','running'].includes(o.state)))return false;
 if(['aborted','paused'].includes(run.executionControl?.state))return true;
 const latest=window.foundationStages.map(stage=>(run.attempts||[]).filter(a=>a.stage===stage&&!a.superseded).sort((a,b)=>b.attempt-a.attempt)[0]);
 const current=latest.find(a=>a?.status!=='approved'||a.stale);
 return Boolean(current&&!current.error?.reset&&(current.error?.code==='PROJECT_EXECUTION_STOPPED'||/execution stopped by the user/i.test(current.error?.message||'')));
};
window.resumeFoundationProgress=async function(api,base,run,{developmentPlanning=false,reviewAttempt}={}){

 return api(base+'bootstrap/continue',{runId:run.id,automated:true,...(reviewAttempt?{reviewAttempt}:{}),...(developmentPlanning?{developmentPlanning:true}:{})});
};
window.foundationProgressView=function(run){
 const stages=window.foundationStages;
 const labels=['Understand the project','Confirm requirements','Design the architecture','Prepare development plan','Organize delivery'];
 const activity=['Reading project documentation and repository','Preparing project requirements','Preparing the architecture recommendation','Preparing the development plan','Preparing Epics and delivery scope'];
 const latest=stages.map(stage=>run.attempts.filter(a=>a.stage===stage&&!a.superseded).sort((a,b)=>b.attempt-a.attempt)[0]);
 const complete=run.lifecycle==='active'?stages.length:latest.filter(a=>a?.status==='approved'&&!a.stale&&!a.progress?.deliveryDecision).length;
 const index=latest.findIndex(a=>a?.status!=='approved'||a.stale);
 let current=index<0?stages.length-1:index;const attempt=latest[current];
 let status='Queued',title='Foundation setup is queued',detail='Waiting for the setup workflow to begin. Progress will update automatically.',tone='queued';
 if(run.lifecycle==='active'||index<0){status='Complete';title='Foundation planning is complete';detail='Continue to Development Planning to review Epics and stories, approve them, and publish to OpenProject. Implementation and QA follow publication.';tone='complete';}
 else if(attempt?.error?.reset){status='Ready to redo';title=labels[current]+' is ready to redo';detail='This step and later steps were reset. Select Continue to recreate the results.';tone='queued';}
 else if(attempt?.stale){status='Needs refresh';title=labels[current]+' needs an update';detail='An upstream input changed. Continue setup to refresh this step.';tone='attention';}
 else if(attempt?.status==='awaiting_approval'&&attempt.progress?.clarification){
  status='Your review';title='Confirm requirements';detail='Open Clarifications Required to review your answers and continue.';tone='review';
 }
 else if(attempt?.status==='awaiting_approval'){status='Your review';title=labels[current]+' is ready for review';detail='Review the results below to continue.';tone='review';}
 else if(['failed','blocked'].includes(attempt?.status)){status='Needs attention';title=labels[current]+' needs attention';detail=attempt.error?.message||'Review the missing information or execution issue below.';tone='attention';}
 else if(attempt?.status==='running'){status='In progress';title=activity[current];detail='Working through your project sources. Progress updates automatically.';tone='running';}
 else if(complete){title='Preparing the next step';detail=labels[current]+' is next. Progress updates automatically.';}
 if(Array.isArray(run.operations)){
  const operation=run.operations.find(o=>stages.includes(o.input?.stage)&&['queued','running'].includes(o.state));
  if(operation){const runningIndex=stages.indexOf(operation.input?.stage);if(runningIndex>=0){current=runningIndex;status=operation.state==='running'?'In progress':'Queued';title=operation.state==='running'?activity[current]:labels[current]+' is queued';detail=operation.state==='running'?'Working in the background. Status updates automatically.':'Waiting for a worker to start this step.';tone=operation.state==='running'?'running':'queued';}}
  if(!operation&&['pending','running'].includes(attempt?.status)&&!attempt?.error?.reset){status='Interrupted';title=labels[current]+' is not running';detail='No Foundation worker is active. Select Continue to resume saved progress, or select Restart step to recreate this step.';tone='attention';}
  if(!operation&&!attempt&&run.lifecycle!=='active'){status='Ready';title=labels[current]+' is ready to start';detail='No Foundation work is running. Select Continue to start the next step.';tone='queued';}
  const failure=latest.find(a=>a?.error&&!a.error.reset&&a.status==='approved');
  if(!operation&&failure){status='Needs attention';title=labels[current]+' needs attention';detail=failure.error.message||'Automatic progression stopped. Select Continue to resume.';tone='attention';}
  if(!operation&&failure?.error?.phase==='delivery_planning'&&['failed','blocked'].includes(run.deliveryPlanning?.state)){
   title='Delivery planning needs attention';detail=run.deliveryPlanning.progress?.error||detail;
  }
 }
 const decisionOwner=latest.find(a=>!a?.error?.reset&&a?.progress?.deliveryDecision);
 const decision=run.operations?.some(o=>['queued','running'].includes(o.state))?undefined:decisionOwner?.progress.deliveryDecision;
 if(decision){current=stages.indexOf(decisionOwner.stage);status='Your decision';title=decision.wholePlan?'Delivery plan is ready for review':'Planning assumptions need your review';detail=decision.wholePlan?'Review the complete story plan and its dependencies before approval.':'Review the flagged assumptions before delivery planning can continue.';tone='review';}
 const foundationComplete=latest.slice(0,3).every(a=>a?.status==='approved'&&!a.stale&&!a.error);
 const developmentNotStarted=!latest[3]||latest[3].error?.reset;
 if(foundationComplete&&developmentNotStarted&&!run.operations?.some(o=>['queued','running'].includes(o.state))){current=3;status='Ready for step 4';title='Architecture approved';detail='Continue with step 4 below to prepare the development plan, then organize delivery.';tone='ready';}
 const stopped=window.foundationStopped(run);
 if(stopped&&tone!=='complete'){status='Stopped';title=labels[current]+' is stopped';detail='Saved progress is retained. Resume from saved progress to continue this step.';tone='stopped';}
 const discovery=current===0&&tone==='running'?latest[0]?.progress?.discovery:null;
 if(discovery?.message){
  const phases={repository:'Inspecting the project repository',documents:'Reading project documentation',extraction:'Reading project documentation',synthesis:'Preparing the project snapshot',retrieval:'Finding supporting project evidence',assessment:'Assessing the project',research:'Researching technical questions',saving:'Saving project understanding',complete:'Project understanding saved'};
  title=phases[discovery.phase]||activity[0];
  const counts=discovery.counts||{},parts=[discovery.message];
  if(counts.sectionsTotal)parts.push((counts.sectionsCompleted||0)+' of '+counts.sectionsTotal+' sections processed'+(counts.documentsTotal?' across '+counts.documentsTotal+' documents':'')+(counts.reusedSections?' · '+counts.reusedSections+' saved sections reused':''));
  if(discovery.at&&Number.isFinite(new Date(discovery.at).getTime()))parts.push('Last progress '+new Date(discovery.at).toLocaleTimeString()+'. Updates automatically.');
  detail=parts.join(' · ');
 }
 return {labels,latest,current,complete,status,title,detail,tone,decision,stopped,foundationComplete,developmentNotStarted};
};
window.foundationFailureGuidance=function(message){
 if(/Model (?:wall|idle) deadline exceeded/i.test(message))return 'A model request reached its time limit. Saved source documents and completed step results are retained. Select Continue to resume; restarting discards saved step results.';
 if(/Unknown rejected alternative|assessment rejected an unknown alternative/i.test(message))return 'The architecture generator referenced an alternative outside its candidate list. Continue retries the assessment using saved candidates; no requirements clarification is needed.';
 if(/Milestone type/i.test(message))return 'Enable a native milestone type in the selected OpenProject project, then retry publication. Saved approval is retained.';
 if(/^Bootstrap context limit: split the source into bounded sections/i.test(message))return 'The previous input estimate stopped this step before the model ran. Continue uses the saved inputs and checks the model budget again.';
 if(/context limit|truncated|output limit/i.test(message))return 'The model request exceeded its input or output budget. Split the planning input or adjust the Foundation model budget before retrying.';
 if(/requires reconciliation|retained result|outcome.*reconciliation|model lane is quarantined/i.test(message))return 'Open model recovery and verify that the model lane is idle. Then select Continue to resume saved progress; do not restart completed planning steps.';
 if(/No eligible architecture|eligibility rule|constraint target|constraint requirement/i.test(message))return 'Inspect the requirements and architecture eligibility report. Correct invalid generated constraint references; clarify a requirement only if the source itself is ambiguous.';
 if(/approval required|assumption approval/i.test(message))return 'Review the assumptions and approve the current plan revision before continuing.';
 if(/fetch failed|ECONN|unavailable|timed?\s*out|dispatch/i.test(message))return 'Check the worker and the named service connection, then continue from the saved checkpoint.';
 if(/invalid|unknown|missing|must be|mismatch|lacks|mandatory|cyclic/i.test(message))return 'Generated planning data failed validation. Retry from the saved checkpoint. If the same error repeats, the generator or its validation rule needs correction; changing your requirements is not the default remedy.';
 return 'Inspect this error and the step activity before retrying. Continue resumes saved checkpoints; restarting also invalidates later steps.';
};
window.foundationOperationFailureIsHistorical=function(run,operation){
 if(operation?.state==='failed'&&['requirements','architecture'].includes(operation.input?.stage)){
  const current=(run.attempts||[]).filter(a=>a.stage==='requirements'&&!a.superseded).sort((a,b)=>b.attempt-a.attempt)[0];
  if(current?.progress?.clarification&&!current.error?.reset){
   if(operation.input.stage==='requirements'&&operation.id!==current.operation_id&&
    (current.attempt>1&&run.attempts.some(a=>a.stage==='requirements'&&a.attempt<current.attempt&&a.operation_id===operation.id)))return true;
   if(operation.input.stage==='architecture'&&Date.parse(operation.started_at)<Date.parse(current.created_at))return true;
  }
 }
 const delivery=run.deliveryPlanning;
 const owner=(run.attempts||[]).find(a=>a.id===delivery?.attempt_id);
 if(operation?.state==='failed'&&operation.input?.stage==='epic_planning'&&delivery?.state==='complete'&&owner?.status==='approved'&&!owner.stale&&!owner.error&&owner.progress?.deliveryDecision?.runId===delivery.id&&owner.progress.deliveryDecision.revision===delivery.revision)return true;
 if(operation?.state!=='failed'||operation.result?.code!=='WORKFLOW_FAILED'||!operation.input?.deliveryOnly)return false;
 const attempt=(run.attempts||[]).filter(a=>a.stage===operation.input.stage&&!a.superseded).sort((a,b)=>b.attempt-a.attempt)[0];
 return Boolean(attempt?.status==='approved'&&!attempt.stale&&!attempt.error&&!attempt.progress?.deliveryDecision&&attempt.progress?.deliveryDrafts?.status==='drafts_ready');
};
window.foundationFailureHistory=function(run,stage,esc,{activityLog=false}={}){
 const operations=(run.operations||[]).filter(o=>o.input?.stage===stage);
 const failed=operations.filter(o=>o.state==='failed');
 const attempts=(run.attempts||[]).filter(a=>a.stage===stage).sort((a,b)=>b.attempt-a.attempt);
 const attempt=attempts[0],latest=operations[0];
 let current=window.foundationOperationFailureIsHistorical(run,latest)?null:latest?.state==='failed'?latest.result?.error||'The workflow failed without an error detail. Inspect the worker execution log.':!['queued','running','succeeded'].includes(latest?.state)&&attempt?.error&&!attempt.error.reset?attempt.error.message:null;
 if(current&&stage==='epic_planning'&&['failed','blocked'].includes(run.deliveryPlanning?.state)&&run.deliveryPlanning.attempt_id===attempt?.id)current=run.deliveryPlanning.progress?.error||current;
 const alert=current&&!window.foundationStopped(run)?'<div class="foundationFailureAlert" role="alert"><strong>Step failed</strong><p>'+esc(current)+'</p><p><strong>Next action:</strong> '+esc(window.foundationFailureGuidance(current))+'</p>'+(/requires reconciliation|retained result|model lane is quarantined/i.test(current)?'<button type="button" data-model-lane-recovery>Open model recovery</button>':'')+'</div>':'';
 let rows=(activityLog?operations:failed).map(o=>{
  const error=o.result?.error||'',at=o.started_at||o.dispatch_after;
  const status=({failed:'Failed',succeeded:'Complete',running:'In progress',queued:'Queued'})[o.state]||o.state;
  return '<li class="foundationActivityEntry"><header><strong>'+esc(error||'Step execution')+'</strong><div class="foundationActivityMeta"><span data-status="'+esc(o.state)+'">'+esc(status)+'</span><time>'+esc(at?new Date(at).toLocaleString():'')+'</time></div></header>'+(error?'<p>'+esc(window.foundationFailureGuidance(error))+'</p>':'')+'</li>';
 }).join('');
 if(activityLog&&stage==='discovery'){
  const checkpoints=attempts.flatMap(a=>(a.progress?.discovery?.history||[]).map(entry=>({...entry,attempt:a.attempt}))).sort((a,b)=>new Date(b.at)-new Date(a.at));
  rows=checkpoints.map(entry=>'<li class="foundationActivityEntry"><header><strong>'+esc(entry.message)+'</strong><div class="foundationActivityMeta"><span>Attempt '+esc(entry.attempt)+'</span><time>'+esc(new Date(entry.at).toLocaleString())+'</time></div></header></li>').join('')+rows;
 }
 return activityLog?(rows?'<ol class="foundationActivityEntries">'+rows+'</ol>':'<p class="arActivityEmpty">No activity for this step yet.</p>'):alert;
};
window.foundationBackgroundStatus=function(run){
 if(window.foundationStopped(run))return 'Stopped \u2014 progress saved';
 const stages=window.foundationStages;
 if(!Array.isArray(run.operations))return 'Background worker status is unavailable.';
 const operation=run.operations.find(o=>stages.includes(o.input?.stage)&&['queued','running'].includes(o.state));
 if(!operation){const latest=run.operations[0];return latest?.state==='failed'&&!window.foundationOperationFailureIsHistorical(run,latest)?'Failed: '+(latest.input?.stage==='epic_planning'&&['failed','blocked'].includes(run.deliveryPlanning?.state)?run.deliveryPlanning.progress?.error||latest.result?.error:latest.result?.error||'The worker did not record an error detail. Inspect the execution log.'):'System Idle';}
 const view=window.foundationProgressView(run),index=stages.indexOf(operation.input?.stage);
 if(operation.state==='running'&&index===0&&view.latest[0]?.progress?.discovery?.message)return 'In progress: '+view.latest[0].progress.discovery.message;
 return (operation.state==='running'?'Running in the background':'Queued — waiting for a worker')+': '+(view.labels[index]||'Foundation')+'.';
};
window.foundationStageResults=function(candidate,esc){
 const content=id=>candidate.artifacts?.find(a=>a.logical_id===id)?.content;
 const discovery=content('discovery'),requirements=content('requirements'),plan=content('development-plan'),epics=content('epic-plan'),validation=content('foundation-validation');
 let body='';
 const list=items=>'<ul>'+items.map(item=>'<li>'+esc(item.title||item.text||String(item))+(item.outcome?' — '+esc(item.outcome):'')+'</li>').join('')+'</ul>';
 if(discovery)body+='<p>'+esc(discovery.summary||'Project discovery saved.')+'</p><p>'+esc(String(discovery.files?.length||0))+' repository files recorded.</p>';
 if(requirements)body+='<p>'+esc(requirements.summary||'Project requirements saved.')+'</p>'+list(requirements.requirements||[]);
 if(plan)body+='<h4>Foundation work</h4>'+list(plan.foundation||[])+'<h4>Features</h4>'+list(plan.features||[]);
 if(epics)body+='<p>Global initiative extraction saved. These are intermediate candidates, not final Epics or stories. Combined-work deduplication, dependency drafting and reporting Epic grouping must finish before plan review.</p><details><summary>Extracted initiative candidates ('+(epics.initiatives||epics.epics||[]).length+')</summary>'+list(epics.initiatives||epics.epics||[])+'</details>';
 if(validation)body+='<p>'+esc(validation.passed?'Readiness checks passed.':'Readiness checks need attention.')+'</p>'+list((validation.checks||[]).map(c=>({title:(c.title||c.id)+': '+(c.passed?'Passed':'Failed')})));
 const eligibility=content('architecture-pattern-eligibility'),inputs=content('architecture-pattern-inputs');
 const unresolved=(inputs?.constraints||requirements?.architectureConstraints||[]).filter(rule=>!rule.known||rule.kind==='review_required');
 if(unresolved.length&&!candidate.error?.reset&&!candidate.clarificationQuestions&&!candidate.hasClarificationPanel){
  body+='<h4>Requirements needing review</h4><p>Architecture selection is blocked until these constraints are clarified in Requirements.</p>'+
   list(unresolved.map(rule=>({title:rule.id+' — '+rule.value,outcome:rule.rationale})));
 }
 if(eligibility?.excluded?.length){
  const reason=id=>{const constraint=inputs?.constraints?.find(c=>c.id===id);return constraint?.rationale?constraint.rationale+' ('+id+')':id;};
  body+='<div class="foundationEligibility"><h4>'+(candidate.error?.reset?'Previous architecture eligibility':'Architecture eligibility')+'</h4><p>'+(candidate.error?.reset?'Saved before the pipeline reset. These exclusions are historical and will be reassessed when Architecture runs again.':'These architecture options do not meet the current requirements.')+'</p>'+eligibility.excluded.map(entry=>{
   const name=entry.profile.components?.map(component=>inputs?.catalog?.entries?.find(pattern=>pattern.id===component.patternId)?.name||component.patternId).join(' + ')||entry.profile.profileId;
   return '<div><strong>'+esc(name)+'</strong><ul>'+[...(entry.failures||[]).map(reason),...(entry.unknown||[]).map(id=>'Unresolved: '+reason(id))].map(text=>'<li>'+esc(text)+'</li>').join('')+'</ul></div>';
  }).join('')+'</div>';
 }

 return body;
};
window.architectureActivityDetails=function(entry,esc){
 const value=text=>esc(String(text??''));
 const date=at=>{const d=new Date(at);return Number.isNaN(d.getTime())?'':d.toLocaleString(undefined,{dateStyle:'medium',timeStyle:'short'});};
 const baseline=entry.type==='draft'&&entry.draft===1;
 const grouped=new Map();for(const change of entry.changes||[]){const list=grouped.get(change.area)||[];list.push(change);grouped.set(change.area,list);}
 let body=entry.summary?'<p class="arHistoryDetailSummary">'+value(entry.summary)+'</p>':'';
 if(entry.scope)body+='<p class="arHistoryDetailScope">'+value(entry.scope)+'</p>';
 for(const [area,changes] of grouped){
  body+='<section class="arHistoryDetailGroup"><h3>'+value(area)+'</h3>'+changes.map(change=>'<article>'+(change.subject?'<h4>'+value(change.subject)+(baseline?'':' <small>'+value(change.kind)+'</small>')+'</h4>':'')+'<table><thead><tr><th>Detail</th>'+(baseline?'<th>First draft</th>':'<th>Previous draft</th><th>This draft</th>')+'</tr></thead><tbody>'+change.fields.map(field=>'<tr><th scope="row">'+value(field.label)+'</th>'+(baseline?'':'<td>'+value(field.before||'None')+'</td>')+'<td>'+value(field.after||'None')+'</td></tr>').join('')+'</tbody></table></article>').join('')+'</section>';
 }
 if(entry.documentTitles?.length)body+='<section class="arHistoryDetailGroup"><h3>Review documents</h3><ul>'+entry.documentTitles.map(title=>'<li>'+value(title)+'</li>').join('')+'</ul></section>';
 if(entry.diagnostics?.length)body+='<section class="arHistoryDetailGroup"><h3>Generation attempts</h3><table><thead><tr><th>When</th><th>Outcome</th><th>Details</th></tr></thead><tbody>'+entry.diagnostics.map(attempt=>'<tr><td>'+value(date(attempt.at))+'<small>'+value(attempt.actor)+'</small></td><td>'+value(attempt.status)+'</td><td>'+value(attempt.message)+'</td></tr>').join('')+'</tbody></table></section>';
 return '<header class="arHistoryDialogHeader"><div><h2>'+value(entry.title)+'</h2><p>'+value((entry.actor&&entry.actor!=='System'?entry.actor+' · ':'')+date(entry.at))+'</p></div><button type="button" data-close-history aria-label="Close activity details">Close</button></header><div class="arHistoryDialogBody">'+body+'</div>';
};

window.architectureActivityMarkup=function(history,esc){
 const entries=(history.entries||[]).filter(entry=>['draft','feedback','approval','documentation','preparation'].includes(entry.type))
  .sort((a,b)=>(Date.parse(b.at)||0)-(Date.parse(a.at)||0));
 if(!entries.length)return '<p class="arActivityEmpty">Activity will appear here when the first architecture draft is generated.</p>';
 const value=text=>esc(String(text??''));
 return '<ol class="arActivityEntries">'+entries.map(entry=>{
  const date=new Date(entry.at),time=Number.isNaN(date.getTime())?'':date.toLocaleString(undefined,{dateStyle:'short',timeStyle:'short'});
  const status=entry.summary||(entry.type==='draft'?(entry.draft===1?'Initial architecture draft created.':'Revised architecture draft created.'):entry.type==='approval'?'Architecture approved.':'');
  return '<li class="arActivityEntry" data-activity-type="'+value(entry.type)+'" data-history-details="'+value(entry.id)+'" role="button" tabindex="0" aria-haspopup="dialog" aria-label="'+value(entry.title+' — view details')+'"><header><strong>'+value(entry.title)+'</strong>'+(time?'<time datetime="'+value(date.toISOString())+'" title="'+value(date.toLocaleString())+'">'+value(time)+'</time>':'')+'</header>'+(status?'<div class="arActivityMeta">'+value(status)+'</div>':'')+(entry.type==='feedback'&&entry.scope?'<p class="arActivityScope">'+value(entry.scope)+'</p>':'')+
   (entry.type==='draft'&&entry.draft===1?'':(entry.highlights||[]).length?'<ul class="arActivityChanges">'+entry.highlights.map(text=>'<li>'+value(text)+'</li>').join('')+'</ul>':'')+'</li>';

 }).join('')+'</ol>';
};

// Render the design for a reviewer, rather than exposing the artifact schema.
window.architectureReviewDocument=function(candidate,project,{esc,automated=false,history={entries:[]},historyError=null}={}){
 const artifact=id=>candidate.artifacts.find(a=>a.logical_id===id)?.content;
 const manifest=artifact('stack-manifest')||artifact('architecture-topology')||{};
 const engineering=artifact('architecture-engineering')||{};
 const foundation=artifact('architecture-foundation')||{};
 const design={...engineering,...foundation,...manifest};
 const patterns=artifact('architecture-pattern-recommendation');
 const inputs=artifact('architecture-pattern-inputs');
 const words=value=>String(value??'').replace(/([a-z])([A-Z])/g,'$1 $2').replace(/[-_]/g,' ').replace(/^./,c=>c.toUpperCase());
 const decode=value=>{
  if(typeof value!=='string')return value;
  const trimmed=value.trim();
  if(/^[\[{"]/.test(trimmed)){try{return JSON.parse(trimmed);}catch{}}
  return value;
 };
 const items=value=>{value=decode(value);return (Array.isArray(value)?value:[value]).filter(v=>v!==undefined&&v!==null&&v!=='');};
 const components=design.components||[];
 const componentName=id=>components.find(c=>c.id===id)?.name||'Unspecified component';
 const patternName=id=>inputs?.catalog?.entries?.find(p=>p.id===id)?.name||words(id);
 const profileName=profile=>(profile?.components||[]).map(c=>patternName(c.patternId)+(c.scope==='components'?' for '+c.componentIds.map(componentName).join(', '):'')).join(' + ')||'Architecture approach';
 const profileLabel=p=>profileName(p.profile)+' · '+words(p.profile.deployment)+(p.profile.serverless?' / serverless':'');
 const references=new Map((patterns?.ranked||[]).map(p=>[p.profileId,profileLabel(p)]));
 const text=value=>{
  value=decode(value);
  if(Array.isArray(value))return value.map(text).filter(Boolean).join('; ');
  if(value&&typeof value==='object'){
   if(value.components&&value.deployment)return profileName(value)+'; '+words(value.deployment)+' deployment'+(value.serverless?'; serverless':'');
   return Object.entries(value).filter(([key])=>!/(?:^id$|hash|revision|componentIds|requirementIds)/i.test(key)).map(([key,v])=>words(key)+': '+text(v)).join('; ');
  }
  let output=String(value??'');
  for(const [id,label] of references){const escaped=id.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');output=output.replace(new RegExp('\\b'+escaped+'\\b','g'),()=>label);}
  return output;
 };
 const prose=value=>esc(text(value));
 const paragraphs=(value,empty='Not specified in this candidate.')=>items(value).length?items(value).map(v=>'<p>'+prose(v)+'</p>').join(''):'<p class="arMissing">'+esc(empty)+'</p>';
 const selected=patterns?.ranked?.find(p=>p.profileId===patterns.selectedProfileId);
 const editable=candidate.status==='awaiting_approval';
 const tabPrefix='architecture-review-'+project.id;
 const section=(key,title,body)=>'<section class="arDocumentSection" role="tabpanel" id="'+esc(tabPrefix+'-panel-'+key)+'" aria-labelledby="'+esc(tabPrefix+'-tab-'+key)+'" data-review-section="'+key+'" tabindex="0"'+(key==='proposal'?'':' hidden')+'><header><h3>'+title+'</h3></header>'+body+'</section>';
 const summary=section('proposal','The proposed design',
  '<div class="arDesignSummary">'+paragraphs(design.targetArchitecture,'The architecture summary has not been generated. Request a revision to complete it.')+'</div>'+
  '<dl class="arFacts"><div><dt>Architecture approach</dt><dd>'+ (selected?prose(profileName(selected.profile)):'Not specified')+'</dd></div><div><dt>Deployment</dt><dd>'+ (selected?esc(words(selected.profile.deployment)+(selected.profile.serverless?' · Serverless':'')):text(design.infrastructure)?prose(design.infrastructure):'Not specified')+'</dd></div></dl>'+
  (selected?'<div class="arReason"><h4>Why this approach</h4>'+paragraphs(selected.rationale)+'</div>':'')+
  (patterns?.override?'<div class="arCallout"><strong>Reviewer override</strong>'+paragraphs(patterns.override.reason)+'</div>':''));
 const uiDecisions=(design.decisions||[]).filter(d=>/design system|design language|visual|typography|user interface|\bui\b|\bux\b|styling|accessibility/i.test(d.title+' '+text(d.choice)));
 const uiStandards=items(design.repositoryStructure).filter(v=>/design system|design language|visual style|typography|styling|accessibility|css conventions/i.test(text(v)));
 const uiDirection=[...uiDecisions.map(d=>text(d.choice)+(d.rationale?' — '+text(d.rationale):'')),...uiStandards];
 const tools=section('tools','Technology & component boundaries',
  '<p class="arSectionDescription">What will be built, which technology it uses, and where its responsibility ends.</p>'+
  (components.length?'<div class="arTableWrap" role="region" aria-label="Proposed technology and component responsibilities" tabindex="0"><table><thead><tr><th>Component &amp; responsibility</th><th>Technology</th><th>Uses</th></tr></thead><tbody>'+components.map(c=>'<tr><th scope="row">'+prose(c.name)+'<span>'+prose(c.responsibility)+'</span></th><td>'+prose(c.technology)+(c.version&&c.version!=='unknown'?'<small>Version '+prose(c.version)+'</small>':'<small>Version not specified</small>')+'</td><td>'+esc((c.dependsOn||[]).map(componentName).join(', ')||'No code dependencies declared')+'</td></tr>').join('')+'</tbody></table></div>':'<p class="arMissing">No components or technologies have been specified.</p>')+
  '<dl class="arFacts"><div><dt>Runtime</dt><dd>'+prose(design.runtimes||[])+'</dd></div><div><dt>Data storage</dt><dd>'+ (items(design.databases).length?prose(design.databases):'No database specified')+'</dd></div></dl>');
 const experience=section('experience','Interface design & interaction',
  '<p class="arSectionDescription">The proposed visual language and interface conventions.</p>'+paragraphs(uiDirection,'Not defined. This candidate does not describe the interface layout or visual design language.')+(!uiDirection.length?'<button type="button" class="arTextAction" data-design-feedback>Request a design direction in feedback →</button>':''));
 const flows=section('flow','How data moves',
  (design.dataFlows?.length?'<p class="arSectionDescription">Documented transfers between components. These connections describe data movement, not a guaranteed execution order.</p><ol class="arFlows">'+design.dataFlows.map(f=>'<li><div class="arFlowRoute"><strong>'+esc(componentName(f.from))+'</strong><span aria-label="to">→</span><strong>'+esc(componentName(f.to))+'</strong></div><p>'+prose(f.description)+'</p></li>').join('')+'</ol>':'<div class="arCallout"><strong>Data flow is not documented</strong><p>This candidate has no defined data transfers. Request a revision if the system exchanges data between components.</p></div>'));
 const decisions=(design.decisions||[]).filter(d=>d.id!==design.patternBinding?.decisionId&&d.title.toLowerCase()!=='architecture pattern'&&!uiDecisions.includes(d));
 const alternativeRows=(patterns?.ranked||[]).filter(p=>p.profileId!==patterns.selectedProfileId);
 const scoreEvidence=patterns?.ranked?.map(p=>'<article class="arEvidence"><h4>'+prose(profileLabel(p))+' — '+(p.total===null?'Incomplete assessment':prose(p.total)+' / 100')+'</h4><p>Criterion scores use a 0–4 scale. Missing evidence leaves the overall assessment incomplete.</p><div class="arTableWrap" tabindex="0" role="region" aria-label="Architecture scoring evidence"><table><thead><tr><th>Criterion</th><th>Score</th><th>Requirement</th></tr></thead><tbody>'+Object.entries(p.scores||{}).map(([key,score])=>'<tr><th scope="row">'+esc(words(key))+'</th><td>'+(score.known?prose(score.value)+' / 4':'Unknown')+'</td><td>'+((score.requirementIds||[]).map(id=>inputs?.requirementEvidence?.find(r=>r.id===id)?.text).filter(Boolean).map(prose).join('<br>')||'No requirement evidence linked')+'</td></tr>').join('')+'</tbody></table></div></article>').join('')||'';
 const revisionOptions='<div class="arRevisionOptions"><h4>Revision options</h4><p class="arSectionDescription">These settings apply when you request changes. They do not modify the current design.</p><label class="arScopeLabel">Type of change<select data-revision-scope><option value="architecture">Revise the current design</option><option value="documentation">Documentation formatting only</option>'+(patterns?'<option value="alternative">Use a different architecture approach</option><option value="reassess">Reassess all architecture approaches</option>':'')+'</select></label>'+(patterns?'<label class="arScopeLabel">Alternative approach<select data-pattern-choice><option value="">Keep the current approach</option>'+patterns.ranked.filter(p=>p.profileId!==patterns.selectedProfileId).map(p=>'<option value="'+esc(p.profileId)+'">'+prose(profileLabel(p))+'</option>').join('')+'</select></label>':'')+'</div>';
 const rationale=section('rationale','Decisions & tradeoffs',
  (decisions.length?'<div class="arDecisions">'+decisions.map(d=>'<article><h4>'+prose(d.title)+'</h4><dl><div><dt>Decision</dt><dd>'+prose(d.choice)+'</dd></div><div><dt>Reason</dt><dd>'+prose(d.rationale)+'</dd></div>'+(items(d.alternatives).length?'<div><dt>Alternatives considered</dt><dd>'+prose(d.alternatives)+'</dd></div>':'')+'</dl></article>').join('')+'</div>':'<p class="arMissing">No additional technology decisions have been documented.</p>')+
  (patterns?'<div data-pattern-review><h4>Other approaches considered</h4><p class="arSectionDescription">Comparison only. To propose a different approach, use “Architecture change” in the decision panel.</p>'+(alternativeRows.length?'<div class="arTableWrap" tabindex="0" role="region" aria-label="Architecture alternatives"><table><thead><tr><th>Approach</th><th>Why it was not chosen</th></tr></thead><tbody>'+alternativeRows.map(p=>'<tr><th scope="row">'+prose(profileLabel(p))+'</th><td>'+prose(patterns.rejectedReasons?.find(r=>r.profileId===p.profileId)?.reason||p.rationale)+'</td></tr>').join('')+'</tbody></table></div>':'<p>No alternative approach was included in this candidate.</p>')+'</div>':'')+revisionOptions);
 const evaluation=section('evidence','Scoring & requirement evidence',scoreEvidence||'<p class="arMissing">No architecture scoring evidence is available for this candidate.</p>');
 const risks=[...new Set(items(selected?.risks))];
 const uncertainties=[...new Set([...items(design.uncertainties),...items(selected?.uncertainties)])];
 const operationalRows=rows=>'<div class="arOperationalRows">'+rows.map(([label,value])=>'<div><h4>'+label+'</h4>'+paragraphs(value,'None documented.')+'</div>').join('')+'</div>';
 const operations=section('operations','Deployment & operations',operationalRows([
  ['Deployment',design.infrastructure],['Environments',design.environments],['Authentication',design.authentication],['Permissions',design.authorization],['Logging & monitoring',design.observability],['Engineering standards',items(design.repositoryStructure).filter(v=>!uiStandards.includes(v))]
 ]));
 const readiness=section('readiness','Risks & implementation readiness',operationalRows([['Constraints',design.constraints],['Known risks',risks],['Open questions',uncertainties]])+
  (design.foundationRequirements?.length?'<div class="arFoundationWork"><h4>Foundation work required before readiness</h4><div class="arTableWrap" tabindex="0" role="region" aria-label="Foundation readiness work"><table><thead><tr><th>Requirement</th><th>Current evidence</th><th>Next action</th></tr></thead><tbody>'+design.foundationRequirements.map(r=>'<tr><th scope="row">'+prose(r.text)+'</th><td>'+esc(words(r.discovery))+'</td><td>'+prose(r.remediation)+'</td></tr>').join('')+'</tbody></table></div></div>':''));
 return '<header class="arHeader"><div><p class="arEyebrow">FOUNDATION / DESIGN DECISION</p><h2>Architecture review</h2><p>'+esc(project.name||'Project')+' · '+(design.manifestVersion?'Design revision '+esc(design.manifestVersion):'Proposed design')+'</p></div><span class="arState">'+esc(candidate.status==='approved'?'Approved':candidate.status==='awaiting_approval'?'Ready for review':candidate.status==='running'?'Revision in progress':candidate.status==='failed'?'Needs attention':'Preparing architecture')+'</span></header>'+
  '<div class="arWorkspace"><nav class="arContents" role="tablist" aria-label="Design details">'+[['proposal','Overview'],['tools','Technology'],['experience','Interface design'],['flow','Data flow'],['rationale','Decisions'],['operations','Operations'],['readiness','Readiness'],['evidence','Evidence']].map(([key,label])=>'<button type="button" role="tab" id="'+esc(tabPrefix+'-tab-'+key)+'" aria-controls="'+esc(tabPrefix+'-panel-'+key)+'" aria-selected="'+(key==='proposal')+'" tabindex="'+(key==='proposal'?'0':'-1')+'" data-review-tab="'+key+'">'+label+'</button>').join('')+'</nav><div class="arDocument">'+summary+tools+experience+flows+rationale+operations+readiness+evaluation+'</div><div class="arResizeGrip" data-review-resize role="separator" tabindex="0" aria-orientation="vertical" aria-label="Resize Feedback and Activity Log" aria-controls="'+esc(tabPrefix+'-decision')+'" title="Drag to resize Feedback and Activity Log. Use Left/Right arrows or Home/End."></div>'+
  '<div class="arActivityHeading"><h3>Feedback</h3></div><aside class="arDecisionPanel arActivityPanel" id="'+esc(tabPrefix+'-decision')+'" data-review-section="decision" tabindex="-1" aria-label="Feedback and Activity Log">'+
  '<div class="arFeedbackComposer"><div class="arFeedbackInput"><textarea data-reason rows="3" maxlength="2000" aria-label="Architecture feedback" placeholder="Describe what should change and why…" aria-describedby="arFeedbackHint"'+(!editable?' disabled':'')+'></textarea><button type="button" class="arSend" data-icon-send data-reject'+(patterns?' data-pattern-override data-pattern-rerun':'')+' aria-label="Send feedback" title="Send feedback"'+(!editable?' disabled':'')+'><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 3 21 12 3 21 6 12 3 3ZM6 12h15"/></svg></button></div><div class="arFeedbackMeta"><p id="arFeedbackHint" class="arHint">'+esc(editable?'Submitting feedback requests a revised design.':candidate.status==='approved'?'Architecture approved.':'Feedback opens when the revised draft is ready.')+'</p><button type="button" class="arTextAction" data-revision-options>Revision options →</button></div><p data-review-message class="arReviewMessage" role="alert" tabindex="-1" hidden></p></div>'+

  '<div class="arLogHeading"><h4>Activity Log</h4></div><div class="arActivityLog" data-activity-log tabindex="0" aria-label="Architecture history since the first draft">'+(historyError&&!history.entries?.length?'':window.architectureActivityMarkup(history,esc))+'</div></aside></div>';
};

window.bindArchitectureReviewResize=function(review){
 const workspace=review.querySelector('.arWorkspace'),panel=review.querySelector('.arDecisionPanel'),grip=review.querySelector('[data-review-resize]');
 const storageKey='autopm.panel.width.architecture-decision';
 let preferred=320;
 try{const saved=Number(localStorage.getItem(storageKey));if(Number.isFinite(saved)&&saved>0)preferred=saved;}catch{}
 const limits=()=>{const width=workspace.getBoundingClientRect().width;return {active:width>850,min:260,max:Math.min(720,Math.max(260,Math.floor(width-370)))}};
 const refresh=()=>{
  const {active,min,max}=limits();grip.tabIndex=active?0:-1;
  if(!active)return;
  const width=Math.round(Math.max(min,Math.min(max,preferred)));
  workspace.style.setProperty('--ar-decision-width',width+'px');
  grip.setAttribute('aria-valuemin',min);grip.setAttribute('aria-valuemax',max);grip.setAttribute('aria-valuenow',width);grip.setAttribute('aria-valuetext',width+' pixels');
 };
 const setWidth=value=>{
  const {active,min,max}=limits();if(!active)return;
  preferred=Math.round(Math.max(min,Math.min(max,value)));
  try{localStorage.setItem(storageKey,String(preferred));}catch{}
  refresh();
 };
 let startX,startWidth;
 grip.onpointerdown=event=>{
  if(!event.isPrimary||event.button!==0||!limits().active)return;
  event.preventDefault();startX=event.clientX;startWidth=panel.getBoundingClientRect().width;
  grip.setPointerCapture(event.pointerId);workspace.classList.add('arResizing');
 };
 grip.onpointermove=event=>{if(grip.hasPointerCapture(event.pointerId))setWidth(startWidth+startX-event.clientX);};
 const release=event=>{if(grip.hasPointerCapture(event.pointerId))grip.releasePointerCapture(event.pointerId);workspace.classList.remove('arResizing');};
 grip.onpointerup=release;grip.onpointercancel=release;grip.onlostpointercapture=()=>workspace.classList.remove('arResizing');
 grip.onkeydown=event=>{
  const {min,max}=limits(),width=panel.getBoundingClientRect().width;
  const values={ArrowLeft:width+24,ArrowRight:width-24,Home:min,End:max};
  if(!Object.hasOwn(values,event.key))return;event.preventDefault();setWidth(values[event.key]);
 };
 grip.ondblclick=()=>setWidth(320);
 const observer=new ResizeObserver(refresh);observer.observe(workspace);refresh();
 return ()=>observer.disconnect();
};

window.foundationPlanningRequest=async function(path,body){
 const response=await fetch('/planning/api/'+path,{method:body?'POST':'GET',headers:body?{'Content-Type':'application/json'}:{},body:body?JSON.stringify(body):undefined});
 const value=await response.json();if(!response.ok)throw Error(value.error||'Could not load planning review');return value;
};
// Resolve review references against saved records before formatting legacy identifiers.
window.foundationAffectedWorkLabels=function(run,project){
 const capitalize=value=>value.replace(/\b[a-z]/g,char=>char.toUpperCase());
 const labels=new Map(),normalize=value=>String(value).trim().toLowerCase().replace(/[^a-z0-9]+/g,'');
 const visit=value=>{
  if(Array.isArray(value)){value.forEach(visit);return;}
  if(!value||typeof value!=='object')return;
  if(typeof value.title==='string'&&value.title.trim()){
   const title=value.title.trim();
   if(typeof value.id==='string')labels.set(normalize(value.id),title);
   labels.set(normalize(title),title);
  }
  Object.values(value).forEach(visit);
 };
 visit(project?.content);visit(run.snapshot);visit(run.output);
 return reference=>{
  const value=String(reference).trim(),title=labels.get(normalize(value));
  if(title)return capitalize(title);
  if(/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(value))return 'Referenced Work (Title Unavailable)';
  // Preserve ordinary titles; make machine-style labels readable without inventing a title.
  if(!/^[a-z0-9]+(?:[-_][a-z0-9]+)+$/.test(value))return capitalize(value);
  return value.split(/[-_]+/).map((word,index)=>['ui','api','ux','db','ci','cd','qa'].includes(word)?word.toUpperCase():word[0].toUpperCase()+word.slice(1)).join(' ');
 };
};
// Whole-plan review: questions are context for grooming, not separate approvals.
window.masterPlanReviewMarkup=function(run,esc,state={}){
 const plan=run.output,stories=plan.masterStories||[],findings=plan.qualityReview?.findings||[],byId=new Map(stories.map(s=>[s.id,s])),approved=run.approval?.revision===run.revision;
 const tab=state.tab||(findings.length?'notes':'stories'),story=byId.get(state.storyId)||stories[0],noteIndex=Math.min(state.noteIndex||0,Math.max(0,findings.length-1)),note=findings[noteIndex];
 const labels=new Map(stories.flatMap(s=>[[s.id,s.title],...(s.deliverySlices||[]).map(d=>[d.id,d.description])]).concat((plan.obligationInventory||[]).map(o=>[o.id,o.responsibility])));
 const plain=text=>String(text||'').replace(/[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}/gi,id=>labels.get(id)||'referenced work');
 const shorten=(text,limit=100)=>text.length>limit?text.slice(0,limit).replace(/\s+\S*$/,'')+'…':text;
 const explain=text=>String(text||'').replace(/[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}/gi,id=>shorten(labels.get(id)||'referenced work'));
 const kind=f=>({duplicate_implementation:'Possible duplicate work',missing_behavior:'Possible missing behavior',unsupported_scope:'Possible extra scope'}[f.kind]||'Scope to review');
 const textList=(items,empty)=>items?.length?'<ul>'+items.map(t=>'<li>'+esc(plain(t))+'</li>').join('')+'</ul>':'<p class="dpMuted">'+esc(empty)+'</p>';
 const noteCount=s=>findings.filter(f=>f.storyIds?.includes(s.id)).length;
 const approvedScope=ids=>[...new Set((plan.obligationInventory||[]).filter(o=>ids.includes(o.id)).map(o=>o.responsibility))];
 const scope=s=>s.scope?.length?s.scope:s.deliverySlices?.map(d=>d.description)||[s.outcome];
 const storyDetail=(s,compact=false)=>'<article class="dpStoryDetail'+(compact?' dpStoryDetail--compact':'')+'"><div class="dpDetailHeading"><div><p class="dpContext">'+esc(plan.epics?.find(e=>e.storyIds.includes(s.id))?.title||(s.foundation?'Foundation':'Delivery story'))+'</p><h4>'+esc(s.title)+'</h4></div>'+(compact?'<button type="button" class="dpTextButton" data-plan-story="'+esc(s.id)+'">Read full story</button>':'')+'</div><div class="dpScope"><h5>Included work</h5>'+textList(scope(s),'No included work recorded.')+'</div>'+(!compact?'<div class="dpVerification"><h5>How completion will be checked</h5><p>'+esc(plain(s.verificationCondition||s.outcome))+'</p></div>'+(approvedScope((s.obligationCoverage||[]).map(c=>c.obligationId)).length?'<details class="dpSecondaryDetails"><summary>Approved requirements covered</summary>'+textList(approvedScope(s.obligationCoverage.map(c=>c.obligationId)),'')+'</details>':'')+(s.exclusions?.length?'<details class="dpSecondaryDetails"><summary>Outside this story</summary>'+textList(s.exclusions,'')+'</details>':'')+'<details class="dpSecondaryDetails"><summary>Prerequisites'+(s.dependencies?.length?' ('+s.dependencies.length+')':'')+'</summary>'+textList((s.dependencies||[]).map(id=>byId.get(id)?.title||'Referenced story'),'This story has no story prerequisites.')+'</details>'+(s.groomingQuestions?.length?'<details class="dpSecondaryDetails"><summary>Questions for grooming ('+s.groomingQuestions.length+')</summary>'+textList(s.groomingQuestions,'')+'</details>':''):'')+'</article>';
 const groups=(plan.epics||[]).map(e=>({...e,members:stories.filter(s=>e.storyIds.includes(s.id))})).filter(e=>e.members.length);
 const unmatched=stories.filter(s=>!groups.some(g=>g.storyIds.includes(s.id)));if(unmatched.length)groups.push({title:'Other delivery stories',members:unmatched});
 let content;
 if(tab==='notes'){
  const related=(note?.storyIds||[]).map(id=>byId.get(id)).filter(Boolean);
  content='<div class="dpReviewGrid"><nav class="dpQueue" aria-label="Review notes">'+findings.map((f,i)=>'<button type="button" class="dpQueueItem" data-plan-note="'+i+'" aria-pressed="'+(i===noteIndex)+'"><span class="dpQueueTitle">'+esc(kind(f))+'</span><span class="dpQueueMeta">'+esc((f.storyIds||[]).map(id=>byId.get(id)?.title).filter(Boolean).join('; ')||'Plan scope')+'</span></button>').join('')+'</nav><div class="dpContent">'+(note?'<div class="dpNoteHeading"><span class="dpAttentionMark" aria-hidden="true">!</span><div><h4>'+esc(kind(note))+'</h4><p>Compare the proposed work below. Request changes if it needs correction, or acknowledge the notes when you are ready to approve.</p></div></div><div class="dpExplanation"><p>'+esc(shorten(explain(note.reason),420))+'</p>'+(explain(note.reason).length>420?'<details><summary>Read the full check explanation</summary><p>'+esc(plain(note.reason))+'</p></details>':'')+'</div>'+(approvedScope(note.obligationIds||[]).length?'<details class="dpSecondaryDetails"><summary>Approved scope cited by this note</summary>'+textList(approvedScope(note.obligationIds),'')+'</details>':'')+'<div class="dpRelatedHeading"><h5>Affected stories</h5><button type="button" class="dpTextButton" data-plan-use-note="'+noteIndex+'">Add this note to a change request</button></div><div class="dpRelatedStories">'+(related.length?related.map(s=>storyDetail(s,true)).join(''):'<p class="dpMuted">This note concerns the overall plan. Browse the stories to compare its scope.</p>')+'</div>':'<div class="dpEmpty"><h4>No review notes</h4><p>Browse the stories and proposed build order, then approve the plan or request changes.</p></div>')+'</div></div>';
 }else if(tab==='stories'){
  content='<div class="dpReviewGrid"><nav class="dpQueue" aria-label="Stories by delivery group">'+groups.map(g=>'<div class="dpQueueGroup"><h4>'+esc(g.title)+' <span>'+g.members.length+'</span></h4>'+g.members.map(s=>'<button type="button" class="dpQueueItem" data-plan-story="'+esc(s.id)+'" aria-pressed="'+(s.id===story?.id)+'"><span class="dpQueueTitle">'+esc(s.title)+'</span>'+(noteCount(s)?'<span class="dpQueueMeta dpQueueMeta--attention">'+noteCount(s)+' review note'+(noteCount(s)===1?'':'s')+'</span>':'')+'</button>').join('')+'</div>').join('')+'</nav><div class="dpContent">'+(story?storyDetail(story)+(noteCount(story)?'<button type="button" class="dpRelatedNote" data-plan-story-notes="'+esc(story.id)+'">Read '+noteCount(story)+' review note'+(noteCount(story)===1?'':'s')+' about this story</button>':''):'<p class="dpMuted">No stories are available.</p>')+'</div></div>';
 }else{
  content='<div class="dpOrder"><div class="dpOrderIntro"><h4>Proposed build order</h4><p>Prerequisites come before the stories that depend on them. Review this order before approving.</p></div><ol>'+stories.map(s=>'<li><button type="button" class="dpTextButton" data-plan-story="'+esc(s.id)+'">'+esc(s.title)+'</button><p>'+(s.dependencies?.length?'After '+s.dependencies.map(id=>esc(byId.get(id)?.title||'Referenced story')).join('; '):'No story prerequisites')+'</p></li>').join('')+'</ol></div>';
 }
 const unresolved=plan.amendment?.unresolvedMappings||[];
 const identities=unresolved.length?'<section class="dpIdentityReview"><h4>Match existing work before approving</h4><p>Choose the published item each proposal continues. Save the choices, then review the updated plan.</p>'+unresolved.map(item=>'<label>'+esc(item.title)+'<select data-amendment-identity="'+esc(item.kind+':'+item.id)+'"><option value="">Choose an identity</option>'+item.candidates.map(candidate=>'<option value="'+esc(candidate.id)+'">'+esc(candidate.title+' — '+candidate.outcome)+'</option>').join('')+'<option value="new">Create a new item; retain previous work</option></select></label>').join('')+'<label>Reason for these choices<textarea data-amendment-reason maxlength="2000"></textarea></label><button type="button" data-save-amendment-identities>Save identity choices</button></section>':'';
 const changes=plan.amendment&&!unresolved.length?'<details class="dpAmendment"><summary>Changes to published work</summary><ul>'+plan.amendment.changed.map(c=>'<li><strong>'+esc(c.after.title)+'</strong><p>Previously: '+esc(c.before.outcome)+'</p><p>Proposed: '+esc(c.after.outcome)+'</p></li>').join('')+'</ul></details>':'';
 return '<div class="deliveryPlanReview"><header class="dpHeader"><div><h3>'+(approved?'Delivery plan approved':'Review delivery plan')+'</h3><p>'+stories.length+' stories in '+groups.length+' delivery groups'+(findings.length?', with '+findings.length+' review note'+(findings.length===1?'':'s')+'.':'. Review their scope and build order.')+'</p></div><span class="dpStatus">'+(approved?'Approved':'Your decision')+'</span></header>'+identities+changes+'<div class="dpTabs" role="tablist" aria-label="Delivery plan views">'+[['notes','Review notes',findings.length],['stories','Stories',stories.length],['order','Build order',null]].map(([key,label,count])=>'<button type="button" role="tab" tabindex="'+(tab===key?'0':'-1')+'" aria-selected="'+(tab===key)+'" data-plan-tab="'+key+'">'+label+(count!==null?'<span>'+count+'</span>':'')+'</button>').join('')+'</div><div class="dpPanel" role="tabpanel" aria-label="'+({notes:'Review notes',stories:'Stories',order:'Build order'}[tab]||'Review notes')+'">'+content+'</div><div class="dpChangeComposer"'+(!state.feedbackOpen?' hidden':'')+'><label for="dp-feedback-'+esc(run.id)+'">What should change?</label><p>Describe the story, scope or ordering changes you want. The current plan stays unapproved while a revision is prepared.</p><textarea id="dp-feedback-'+esc(run.id)+'" data-master-feedback maxlength="2000" rows="4" placeholder="For example: keep error handling separate from the calculation story.">'+esc(state.feedback||'')+'</textarea></div><footer class="dpDecisionBar"><div class="dpDecisionCopy"><strong>'+(state.feedbackOpen?'Request a revised plan':approved?'Ready to continue':'Choose what happens next')+'</strong><p>'+(state.feedbackOpen?'Send your changes, or cancel to return to approval.':'Approval saves this plan. Publishing and starting work are separate actions.')+'</p>'+(findings.length&&!approved?'<label class="dpAcknowledgement"><input type="checkbox" data-quality-ack'+(state.acknowledged?' checked':'')+'> I have reviewed the '+findings.length+' review note'+(findings.length===1?'':'s')+'.</label>':'')+'</div><div class="dpDecisionActions"><button type="button" class="dpTextButton" data-plan-cancel-changes'+(!state.feedbackOpen?' hidden':'')+'>Cancel</button><button type="button" class="dpChangeAction" data-master-update>'+(state.feedbackOpen?'Send change request':'Request changes')+'</button><div data-plan-approval-slot></div></div><p data-master-status role="status" aria-live="polite"></p></footer></div>';
};
window.renderMasterPlanReview=function(run,mount,{esc,approveButton,onApprove,onRequestChanges,feedbackDraft,onFeedback}){
 const approved=run.approval?.revision===run.revision,unresolved=run.output.amendment?.unresolvedMappings?.length>0,findings=run.output.qualityReview?.findings||[];
 const state=mount.deliveryPlanReviewState?.revision===run.revision?mount.deliveryPlanReviewState:{revision:run.revision,tab:findings.length?'notes':'stories',storyId:run.output.masterStories[0]?.id,noteIndex:0,feedback:feedbackDraft?.revision===run.revision?feedbackDraft.value:'',feedbackOpen:Boolean(feedbackDraft?.revision===run.revision&&feedbackDraft.value),acknowledged:false};
 mount.deliveryPlanReviewState=state;let requestKey,busy=false;
 const blocked=()=>Boolean(unresolved||busy||approveButton.getAttribute?.('data-delivery-locked')==='true'||state.feedbackOpen||!approved&&findings.length&&!state.acknowledged);
 function render(){
  mount.innerHTML=window.masterPlanReviewMarkup(run,esc,state);
  const feedback=mount.querySelector('[data-master-feedback]'),notice=mount.querySelector('[data-master-status]'),update=mount.querySelector('[data-master-update]'),ack=mount.querySelector('[data-quality-ack]'),slot=mount.querySelector('[data-plan-approval-slot]');
  slot?.append?.(approveButton);approveButton.hidden=false;approveButton.disabled=blocked();approveButton.textContent=approved?'Continue to publishing':'Approve plan';
  if(feedback)window.offerApprovedChanges?.(run.project,feedback);
  if(feedback){feedback.value=state.feedback;feedback.oninput=()=>{state.feedback=feedback.value;onFeedback?.({revision:run.revision,value:state.feedback});};}
  if(ack){ack.checked=state.acknowledged;ack.onchange=()=>{state.acknowledged=ack.checked;approveButton.disabled=blocked();};}
  approveButton.onclick=async()=>{if(approveButton.disabled||blocked())return;busy=true;approveButton.disabled=true;update.disabled=true;try{await onApprove(async()=>{if(!approved)await window.foundationPlanningRequest('runs/'+run.id+'/approve',{revision:run.revision,...(findings.length?{acknowledgeQualityFindings:state.acknowledged}:{})});},notice);}catch(error){notice.textContent=error.message;}finally{busy=false;approveButton.disabled=blocked();update.disabled=!onRequestChanges;}};
  update.disabled=busy||!onRequestChanges;
  update.onclick=async()=>{
   if(!state.feedbackOpen){state.feedbackOpen=true;render();mount.querySelector('[data-master-feedback]')?.focus?.();return;}
   const reason=feedback.value.trim();if(!reason){notice.textContent='Describe the changes you want.';feedback.focus();return;}
   busy=true;update.disabled=true;approveButton.disabled=true;requestKey??=crypto.randomUUID();
   try{const result=await onRequestChanges({proposalId:run.id,revision:run.revision,reason,requestKey},notice);if(result!==false)notice.textContent='Change request sent. Preparing a revised plan…';}catch(error){notice.textContent=error.message;}finally{busy=false;update.disabled=!onRequestChanges;approveButton.disabled=blocked();}
  };
  if(unresolved){const save=mount.querySelector('[data-save-amendment-identities]');save.onclick=async()=>{const fields=[...mount.querySelectorAll('[data-amendment-identity]')],reason=mount.querySelector('[data-amendment-reason]').value.trim();if(fields.some(f=>!f.value)||!reason){notice.textContent='Choose every identity and explain the choices.';return;}save.disabled=true;try{const next=await window.foundationPlanningRequest('runs/'+run.id+'/resolve-amendment',{revision:run.revision,reason,decisions:Object.fromEntries(fields.map(f=>[f.dataset.amendmentIdentity,f.value]))});window.renderMasterPlanReview(next,mount,{esc,approveButton,onApprove,onRequestChanges,feedbackDraft,onFeedback});}catch(error){notice.textContent=error.message;save.disabled=false;}};}
 }
 mount.onclick=event=>{
  const target=event.target?.closest?.('button');if(!target||target.disabled||busy)return;
  if(target.dataset.planTab){state.tab=target.dataset.planTab;render();mount.querySelector('[data-plan-tab="'+state.tab+'"]')?.focus?.();}
  else if(target.dataset.planNote!==undefined){state.noteIndex=Number(target.dataset.planNote);state.tab='notes';render();mount.querySelector('[data-plan-note="'+state.noteIndex+'"]')?.focus?.();}
  else if(target.dataset.planStory){state.storyId=target.dataset.planStory;state.tab='stories';render();mount.querySelector('[data-plan-story="'+state.storyId+'"]')?.focus?.();}
  else if(target.dataset.planStoryNotes){state.noteIndex=Math.max(0,findings.findIndex(f=>f.storyIds?.includes(target.dataset.planStoryNotes)));state.tab='notes';render();}
  else if(target.dataset.planUseNote!==undefined){const note=findings[Number(target.dataset.planUseNote)],byId=new Map(run.output.masterStories.map(s=>[s.id,s]));state.feedbackOpen=true;state.feedback=[state.feedback,note.storyIds.map(id=>byId.get(id)?.title).filter(Boolean).join('; ')+': '+note.reason.replace(/[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}/gi,()=> 'referenced work')].filter(Boolean).join('\n\n');onFeedback?.({revision:run.revision,value:state.feedback});render();mount.querySelector('[data-master-feedback]')?.focus?.();}
  else if(target.hasAttribute?.('data-plan-cancel-changes')){state.feedbackOpen=false;render();}
 };
 mount.onkeydown=event=>{if(!event.target?.closest?.('[data-plan-tab]')||!['ArrowRight','ArrowLeft','Home','End'].includes(event.key))return;event.preventDefault();const keys=['notes','stories','order'],index=keys.indexOf(state.tab);state.tab=event.key==='Home'?keys[0]:event.key==='End'?keys[2]:keys[(index+(event.key==='ArrowRight'?1:2))%3];render();mount.querySelector('[data-plan-tab="'+state.tab+'"]')?.focus?.();};
 render();
};

window.approveFoundationPlanAndOpenPlanning=async function(save,continuePlanning){
 await save();
 const result=await continuePlanning();
 document.querySelector('.planningSteps a[href="#planning-step-2"]')?.click();
 return result;
};
window.renderFoundationDeliveryReview=async function(project,mount,{decision,esc,approveButton,onApprove,onRequestChanges,feedbackDraft,onFeedback,onLoadActivity,failureActivity=''}){
 const reviewToken=Symbol('delivery-review');mount.foundationDeliveryReviewToken=reviewToken;
 mount.textContent='Loading planning assumptions…';approveButton.hidden=false;approveButton.disabled=true;
 try{
  const r=await window.foundationPlanningRequest('runs/'+encodeURIComponent(decision.runId));
  if(!mount.isConnected||mount.foundationDeliveryReviewToken!==reviewToken)return;
  if(r.project!==project.id||r.id!==decision.runId)throw Error('The saved review does not belong to this project. Approval is unavailable.');
  if(r.stale)throw Error(r.staleReason||'The plan uses earlier project inputs. It cannot be approved until delivery planning is regenerated.');
  if(r.state!=='complete'||!r.output)throw Error('Delivery planning has not finished. The assumptions will be available when it completes.');
  if(r.output.pipeline==='work-first-v1'&&r.output.masterStories)return window.renderMasterPlanReview(r,mount,{esc,approveButton,onApprove,onRequestChanges,feedbackDraft,onFeedback});
  const items=r.output.epics||r.output.stories||[],groups=new Map(),affectedLabel=window.foundationAffectedWorkLabels(r,project);
  for(const issue of [...(r.output.uncertainty||[]),...items.flatMap(item=>item.uncertainty||[])]){
   if(!issue.approvalRequired)continue;
   const text=issue.issue.trim().replace(/\s+/g,' '),key=text.normalize('NFKC').toLowerCase(),group=groups.get(key)||{issue:text,affected:new Set()};
   for(const id of issue.affectedItems||[])group.affected.add(affectedLabel(id));
   groups.set(key,group);
  }
  const assumptionGroups=[...groups.values()],filterLabels=[...new Set(assumptionGroups.flatMap(group=>[...group.affected]))].sort((a,b)=>a.localeCompare(b)),hasUnassigned=assumptionGroups.some(group=>!group.affected.size);
  mount.innerHTML='<div class="foundationDeliveryReview" aria-label="Delivery planning review">'+(decision.revision&&r.revision!==decision.revision?'<p role="status">This plan was updated. Review the latest assumptions below before approving.</p>':'')+
   '<div class="foundationDeliveryFeedback"><div class="foundationDeliveryFeedbackTools"><label for="delivery-feedback-'+esc(r.id)+'">Request Changes</label><a href="#" data-delivery-activity>Activity Log</a></div><div class="foundationDeliveryInput"><textarea id="delivery-feedback-'+esc(r.id)+'" data-delivery-feedback maxlength="2000" rows="3" placeholder="Describe changes to the assumptions, missing work, or story scope.">'+esc(feedbackDraft?.revision===r.revision?feedbackDraft.value:'')+'</textarea><button type="button" class="arSend" data-send-delivery-feedback data-icon-send aria-label="Send feedback" title="Send feedback"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 3 21 12 3 21 6 12 3 3ZM6 12h15"/></svg></button></div><p data-delivery-message role="status" tabindex="-1"></p></div>'+
   '<section class="foundationAssumptionsSection" aria-label="Planning Assumptions"><h3>Planning Assumptions</h3>'+
   (groups.size?'<div class="foundationAssumptionFilters"><details><summary>Filter by Affected Work <span data-filter-selected></span></summary><div class="foundationFilterOptions">'+filterLabels.map((title,index)=>'<label><input type="checkbox" data-assumption-filter value="'+index+'"><span>'+esc(title)+'</span></label>').join('')+(hasUnassigned?'<label><input type="checkbox" data-assumption-filter value="unassigned"><span>No Affected Work</span></label>':'')+'</div></details><button type="button" data-clear-assumption-filters hidden>Clear</button><span data-assumption-count role="status">'+groups.size+' of '+groups.size+'</span></div>':'')+
   (groups.size?'<ol class="foundationAssumptions">'+[...groups.values()].map((group,index)=>'<li data-assumption-row="'+index+'"><p><strong>'+esc(group.issue)+'</strong></p>'+(group.affected.size?'<div class="foundationAffectedLabels"><span class="foundationAffectedCaption">Affected Work:</span> '+[...group.affected].map(title=>{const tone=Array.from(title).reduce((hash,char)=>(hash*31+char.codePointAt(0))>>>0,0)%5;return '<span class="foundationAffectedLabel" data-tone="'+tone+'">'+esc(title)+'</span>';}).join('')+'</div>':'')+'</li>').join('')+'</ol><p data-assumption-empty hidden>No assumptions match the selected filters.</p>':'<p>No open assumptions.</p>')+'</section>'+
   '<section class="foundationDeliveryPlan" aria-label="Proposed '+(r.stage==='stories'?'Stories':'Epics')+'"><h3>Proposed '+(r.stage==='stories'?'Stories':'Epics')+' ('+items.length+')</h3>'+'<table class="foundationProposedTable"><thead><tr><th scope="col" class="foundationStoryNumber" aria-label="Serial number">#</th><th scope="col">'+(r.stage==='stories'?'Story':'Epic')+'</th><th scope="col">Outcome</th></tr></thead><tbody>'+items.map((item,index)=>'<tr><td class="foundationStoryNumber">'+(index+1)+'</td><th scope="row">'+esc(item.title)+'</th><td>'+esc(item.outcome||item.purpose||'')+((item.scope||[]).length?'<details><summary>Scope</summary><ul>'+item.scope.map(text=>'<li>'+esc(text)+'</li>').join('')+'</ul></details>':'')+'</td></tr>').join('')+'</tbody></table>'+'</section></div>';
  const filterInputs=[...mount.querySelectorAll('[data-assumption-filter]')],clearFilters=mount.querySelector('[data-clear-assumption-filters]');
  const applyFilters=()=>{
   const selected=filterInputs.filter(input=>input.checked).map(input=>input.value==='unassigned'?null:filterLabels[Number(input.value)]);
   let visible=0;
   mount.querySelectorAll('[data-assumption-row]').forEach(row=>{
    const group=assumptionGroups[Number(row.dataset.assumptionRow)];
    row.hidden=selected.length>0&&!selected.some(title=>title===null?!group.affected.size:group.affected.has(title));
    if(!row.hidden)visible++;
   });
   clearFilters.hidden=!selected.length;
   mount.querySelector('[data-filter-selected]').textContent=selected.length?'('+selected.length+')':'';
   mount.querySelector('[data-assumption-count]').textContent=visible+' of '+groups.size;
   mount.querySelector('[data-assumption-empty]').hidden=visible>0;
  };
  filterInputs.forEach(input=>input.onchange=applyFilters);
  if(clearFilters)clearFilters.onclick=()=>{filterInputs.forEach(input=>input.checked=false);applyFilters();};
  const feedback=mount.querySelector('[data-delivery-feedback]'),notice=mount.querySelector('[data-delivery-message]');
  window.offerApprovedChanges?.(project.id,feedback);
  const activity=document.createElement('dialog');activity.className='arHistoryDialog foundationFeedbackActivity';activity.setAttribute('aria-label','Step 5 activity log');
  activity.innerHTML='<header class="arHistoryDialogHeader"><div><h2>Activity Log</h2><p>Step 5 · Planning & Delivery</p></div><button type="button" data-close-activity aria-label="Close activity log">Close</button></header><div class="arHistoryDialogBody">'+failureActivity+'<div data-activity-entries></div><button type="button" data-earlier-activity hidden>Load earlier activity</button></div>';
  mount.append(activity);
  activity.querySelector('[data-close-activity]').onclick=()=>activity.close();
  let entries=[],loading=false;
  const loadActivity=async older=>{
   if(loading)return;loading=true;
   const list=activity.querySelector('[data-activity-entries]'),more=activity.querySelector('[data-earlier-activity]');more.disabled=true;
   if(!older)list.textContent='Loading activity…';
   try{
    const rows=await onLoadActivity(older?entries.at(-1)?.id:undefined);
    if(!activity.isConnected)return;
    entries=[...new Map([...(older?entries:[]),...rows].map(e=>[String(e.id),e])).values()].sort((a,b)=>new Date(b.at)-new Date(a.at)||String(b.id).localeCompare(String(a.id),undefined,{numeric:true}));
    list.innerHTML=entries.length?'<ol>'+entries.map(e=>{
     const d=e.detail||{},text=d.reason||d.feedback||d.message||d.rationale||(typeof d.error==='string'?d.error:d.error?.message)||'';
     return '<li class="foundationActivityEntry"><header><strong>'+esc(e.action)+'</strong><div class="foundationActivityMeta">'+(d.status?'<span>'+esc(d.status)+'</span>':'')+'<time>'+esc(new Date(e.at).toLocaleString())+'</time></div></header>'+(e.actor?'<p class="muted">'+esc(e.actor)+'</p>':'')+(typeof text==='string'&&text?'<p>'+esc(text)+'</p>':'')+(d.changes?.length?'<h4>Plan changes</h4><table class="foundationFeedbackChanges"><thead><tr><th>Change</th><th>Before</th><th>After</th></tr></thead><tbody>'+d.changes.map(change=>'<tr><th scope="row">'+esc(change.title)+'</th><td>'+esc(change.before||'—')+'</td><td>'+esc(change.after||'—')+'</td></tr>').join('')+'</tbody></table>':d.hasResult?'<p>No changes to story scope or flagged assumptions were found in the revised plan.</p>':'')+'</li>';
    }).join('')+'</ol>':'<p>No activity yet.</p>';
    more.hidden=true;
   }catch(error){if(activity.isConnected){if(!older)list.textContent='Could not load activity: '+error.message;else notice.textContent='Could not load earlier activity: '+error.message;}}
   finally{loading=false;more.disabled=false;}
  };
  mount.closest('.foundationStagePanel')?.querySelector('[data-step-activity]')?.setAttribute('hidden','');
  mount.querySelector('[data-delivery-activity]').onclick=event=>{event.preventDefault();activity.showModal();void loadActivity(false);};
  activity.querySelector('[data-earlier-activity]').onclick=()=>void loadActivity(true);
  let requestKey;
  feedback.oninput=()=>{requestKey=null;feedback.removeAttribute('aria-invalid');onFeedback?.({revision:r.revision,value:feedback.value});};
  const alreadyApproved=r.approval?.revision===r.revision;
  approveButton.disabled=false;
  approveButton.textContent=alreadyApproved?'Continue approved plan':'Approve plan and continue';
  if(alreadyApproved)notice.textContent='Plan approval is saved. Continue to prepare story drafts; publish separately in Development Planning.';
  approveButton.onclick=async()=>{
   if(approveButton.disabled)return;
   await onApprove(async()=>{if(!alreadyApproved)await window.foundationPlanningRequest('runs/'+r.id+'/approve',{revision:r.revision,acceptUncertainty:true});},notice);
  };
  const sendButton=mount.querySelector('[data-send-delivery-feedback]');
  if(onRequestChanges){
   sendButton.onclick=async()=>{
    if(sendButton.disabled)return;
    const reason=feedback.value.trim();
    if(!reason){notice.textContent='Describe what should change before requesting a revision.';feedback.setAttribute('aria-invalid','true');feedback.focus();return;}
    requestKey??=crypto.randomUUID();
    const success=await onRequestChanges({proposalId:r.id,revision:r.revision,reason,requestKey},notice);
    if(success===false&&sendButton.isConnected)sendButton.disabled=false;
   };
  }
 }catch(error){if(mount.isConnected&&mount.foundationDeliveryReviewToken===reviewToken)mount.textContent=error.message;}
};

// Saved review references survive page reloads and background continuation.
window.foundationSavedDeliveryReview=function(run){
 const attempt=(run?.attempts||[]).filter(a=>a.stage==='epic_planning'&&!a.superseded).sort((a,b)=>b.attempt-a.attempt)[0];
 if(!attempt||attempt.error?.reset||attempt.stale)return null;
 if(attempt.progress?.deliveryDecision)return attempt.progress.deliveryDecision;
 const published=attempt.progress?.delivery?.stories;
 const last=published?.[published.length-1];
 return last?.runId?{runId:last.runId,revision:null}:null;
};

window.foundationPlanningEpoch=function(run){
 return (run?.attempts||[]).map(a=>a.progress?.reset).filter(Boolean).sort((a,b)=>String(b.at).localeCompare(String(a.at)))[0]?.id||'';
};
window.clearFoundationPlanningCache=function(project,mount){
 delete project.savedPlanningReview;
 delete mount.foundationApprovedDeliveryReview;
 delete mount.foundationDeliveryFeedbackDraft;
};

window.renderProjectBootstrap=async function(project,mount,{api,esc,snapshot}){
 const renderRoot=mount,renderVersion=(mount.foundationRenderVersion||0)+1;mount.foundationRenderVersion=renderVersion;
 const base='features/'+project.id+'/',stages=window.foundationStages;
 clearTimeout(mount.foundationPollTimer);
 let runs=snapshot||await api(base+'bootstrap'),run=runs[0];
 if(renderRoot.foundationRenderVersion!==renderVersion)return;
 const planningEpoch=window.foundationPlanningEpoch(run);
 if(renderRoot.foundationPlanningEpoch!==undefined&&renderRoot.foundationPlanningEpoch!==planningEpoch)window.clearFoundationPlanningCache(project,renderRoot);
 renderRoot.foundationPlanningEpoch=planningEpoch;
 renderRoot.foundationRuns=runs;
 const currentAttempts=run?stages.map(stage=>run.attempts.filter(a=>a.stage===stage).sort((a,b)=>b.attempt-a.attempt)[0]).filter(Boolean):[];
 const automated=run?.intake?.automation==='document-driven';
 const architectureReviewActive=(!mount.foundationSelectedStage||mount.foundationSelectedStage==='architecture')&&currentAttempts.some(a=>a.stage==='architecture'&&a.status==='awaiting_approval'&&!a.error?.reset);
 mount.classList.toggle('foundationReviewActive',architectureReviewActive);
 const heading=value=>value.replaceAll('_',' ').replace(/\b[a-z]/g,c=>c.toUpperCase());
 const oldReview=mount.querySelector('.architectureReview');
 if(oldReview?.querySelector('[data-reason]'))mount.foundationFeedbackDraft={revision:oldReview.dataset.reviewRevision,value:oldReview.querySelector('[data-reason]').value};
 const activeReviewSection=mount.querySelector('[data-review-tab][aria-selected="true"]')?.dataset?.reviewTab||'proposal';
 const rootMount=mount;
 rootMount.architectureResizeCleanup?.();rootMount.architectureResizeCleanup=null;
 if(!rootMount.querySelector('[data-foundation-setup]'))rootMount.innerHTML='<p id="bootstrapMessage" role="status" hidden></p>';
 const message=text=>{
  const inline=rootMount.classList.contains('foundationReviewActive')?rootMount.querySelector('.foundationStagePanel>p'):rootMount.querySelector('.foundationCurrent p');
  const notice=inline||rootMount.querySelector('#bootstrapMessage');
  notice.textContent=text;notice.hidden=!text;
 };
 const action=async(fn,noticeTarget)=>{
  if(rootMount.getAttribute('aria-busy')==='true')return;
  const owner=Symbol('foundation-action');rootMount.foundationActionOwner=owner;
  const release=()=>{if(rootMount.foundationActionOwner===owner){rootMount.removeAttribute('aria-busy');delete rootMount.foundationActionOwner;}};
  rootMount.setAttribute('aria-busy','true');
  const clicked=document.activeElement;
  const button=clicked?.tagName==='BUTTON'&&rootMount.contains(clicked)?clicked:null;
  const label=button?.textContent,iconButton=button?.hasAttribute('data-icon-send');
  if(button){button.disabled=true;button.setAttribute('aria-busy','true');if(!iconButton)button.textContent='Working…';}
  try{
   const result=await fn();
   release();
   const scrollPosition={left:window.scrollX,top:window.scrollY};
   await window.renderProjectBootstrap(project,rootMount,{api,esc});
   window.scrollTo?.({...scrollPosition,behavior:'instant'});
   if(result?.publicationPending)message('Architecture approval recorded. Publish the approved architecture below to continue Foundation.');
   if(result?.startContinuationError)message('Foundation was saved. Use the progress controls to resume. '+result.startContinuationError);
   return true;
  }catch(error){if(noticeTarget?.isConnected){noticeTarget.textContent=error.message;noticeTarget.hidden=false;noticeTarget.focus();}else message(error.message);return false;}
  finally{
   release();
   if(button?.isConnected){if(!iconButton)button.textContent=label;button.removeAttribute('aria-busy');button.disabled=button.hasAttribute('data-start-foundation')&&Boolean(rootMount.querySelector('.foundationProgressCard'));}
  }
 };
 if(!rootMount.querySelector('[data-foundation-setup]')){
  const destination=project.projectId?project.trackerProjectId:project.planningDestination||project.content?.openProject?.id;
  if(!destination){mount.insertAdjacentHTML('beforeend','<p>Connect an OpenProject destination above to start foundation planning.</p>');return;}
  const section=document.createElement('section');
  section.setAttribute('data-foundation-setup','');
  section.innerHTML='<div class="foundationSetupActions" role="group" aria-label="Foundation setup actions"><button type="button" data-connect-repo>Connect Existing Repo</button><button type="button" class="primary" data-start-foundation>Start Foundation</button></div>'+
   '<dialog class="wpDrawer foundationRepoDrawer" aria-labelledby="foundationRepoHeading"><header><h2 id="foundationRepoHeading">Connect Existing Repo</h2><button type="button" data-close-repo aria-label="Close repository settings">Close</button></header>'+
   '<p>Choose the existing repository registered with your Runner. Foundation will read it during Discovery.</p><form data-repo-form>'+
   '<label>Repository ID<input name="repositoryId" required pattern="[A-Za-z0-9_-]+" autocomplete="off"></label><p class="muted">Use the Runner repository ID, not a Git URL or local folder path.</p>'+
   '<label>Base branch<input name="baseBranch" required maxlength="200" value="main"></label>'+
   '<label>Approved base commit SHA (optional)<input name="baseSha" pattern="([a-fA-F0-9]{40}|[a-fA-F0-9]{64})" autocomplete="off"></label>'+
   '<p data-repo-status role="status"></p><div class="foundationRepoActions"><button type="button" data-cancel-repo>Cancel</button><button type="submit" class="primary">Save repository connection</button></div></form></dialog>';
  const drawer=section.querySelector('dialog'),form=section.querySelector('[data-repo-form]'),notice=section.querySelector('[data-repo-status]');
  section.querySelector('[data-connect-repo]').onclick=()=>{
   const settings=project.content.settings??{};
   for(const key of ['repositoryId','baseBranch','baseSha'])form.elements.namedItem(key).value=settings[key]??(key==='baseBranch'?'main':'');
   notice.textContent='';drawer.showModal();
  };
  for(const close of section.querySelectorAll('[data-close-repo],[data-cancel-repo]'))close.onclick=()=>drawer.close();
  form.onsubmit=async event=>{
   event.preventDefault();const submit=form.querySelector('[type="submit"]');submit.disabled=true;notice.textContent='Saving repository connection…';
   try{
    const latest=await api(base.slice(0,-1)),settings=latest.content.settings??{};
    const updated=await api(base+'settings',{version:latest.version,publicationEpoch:latest.publicationEpoch,
     topK:settings.topK??8,storyBudget:settings.storyBudget??16000,
     repositoryId:form.elements.namedItem('repositoryId').value.trim(),baseBranch:form.elements.namedItem('baseBranch').value.trim(),baseSha:form.elements.namedItem('baseSha').value.trim()});
    project={...project,...updated};
    section.querySelector('[data-connect-repo]').textContent='Repository settings';
    notice.textContent=run?'Repository connection saved. Reset from Discovery to use it in a new Foundation assessment.':'Repository connection saved. Start Foundation to read the repository.';
    drawer.close();
   }catch(error){notice.textContent=error.message;}
   finally{submit.disabled=false;}
  };
  const pendingKey='autopm.bootstrap.start.'+project.id;
  let pending;
  if(project.projectId){
   pending=JSON.parse(sessionStorage.getItem(pendingKey)||'null');
   const info=document.createElement('p');
   info.dataset.projectBaseline='';
   info.textContent=pending&&!run?'A start request is pending. Select Start Foundation to resume.':'Planning uses the project foundation automatically.';
   section.append(info);
  }
  section.querySelector('[data-start-foundation]').onclick=()=>{
   const button=section.querySelector('[data-start-foundation]');
   if(button.disabled)return;button.disabled=true;button.textContent='Starting Foundation…';
   void action(async()=>{
    if(pending){
     const saved=await api(base+'bootstrap');
     if(saved.length){pending=null;if(project.projectId)sessionStorage.removeItem(pendingKey);return;}
    }
    // Reconcile an uncertain legacy start before sending a current request.
    if(pending?.intake?.useSharedFoundation)pending=null;
    pending??={requestKey:crypto.randomUUID(),automated:true};
    if(project.projectId)sessionStorage.setItem(pendingKey,JSON.stringify(pending));

    let result;
    try{result=await api(base+'bootstrap',pending);}
    catch(error){
     if([400,403,404].includes(error.status)){
      // The start route saves the run before dispatching its continuation.
      // A failed read leaves the original request available for reconciliation.
      const saved=await api(base+'bootstrap');
      pending=null;
      if(project.projectId)sessionStorage.removeItem(pendingKey);
      if(saved.length)return {startContinuationError:error.message};

     }
     throw error;
    }
    pending=null;
    if(project.projectId)sessionStorage.removeItem(pendingKey);
    return result;
   }).finally(()=>{
    if(button.textContent==='Starting Foundation…'){button.disabled=false;button.textContent='Start Foundation';}
   });
  };
  rootMount.append(section);
  const work=document.createElement('div');work.setAttribute('data-foundation-work','');rootMount.append(work);
 }
 const start=rootMount.querySelector('[data-start-foundation]');
 if(run&&project.projectId){
  sessionStorage.removeItem('autopm.bootstrap.start.'+project.id);
  const info=rootMount.querySelector('[data-project-baseline]');
  if(info)info.textContent=run.intake?.useSharedFoundation?'This earlier plan retains its original foundation dependencies.':'Planning uses the project foundation automatically.';
 }
 start.disabled=Boolean(run);start.hidden=Boolean(run);start.textContent='Start Foundation';
 const repository=rootMount.querySelector('[data-connect-repo]');
 repository.textContent=project.content?.settings?.repositoryId?'Repository settings':'Connect Existing Repo';
 repository.hidden=false;
 mount=rootMount.querySelector('[data-foundation-work]');
 mount.innerHTML='';
 if(!run)return;
 const view=window.foundationProgressView(run);
 const linkedStage=location.hash.match(/\/foundation\/([^/]+)$/)?.[1];
 const selectedStage=(stages.includes(rootMount.foundationSelectedStage)?rootMount.foundationSelectedStage:null)||(stages.includes(linkedStage)?linkedStage:null)||(architectureReviewActive?'architecture':stages[view.current]),selectedIndex=stages.indexOf(selectedStage);
 rootMount.foundationSelectedStage=selectedStage;
 const selectedAttempt=view.latest[selectedIndex];
 const operations=run.operations||[],activeOperation=operations.find(o=>['queued','running'].includes(o.state));
 const busy=Boolean(activeOperation);
 const background=window.foundationBackgroundStatus(run);
 const executionState=activeOperation?.state||(Array.isArray(run.operations)?'idle':'unknown');
 const canReset=!busy&&stages.slice(0,selectedIndex).every((_,i)=>view.latest[i]?.status==='approved'&&!view.latest[i]?.stale);
 const stepStatus=(a,isBusy=busy,operation=activeOperation)=>a?.status==='awaiting_approval'&&a.progress?.clarification?'Review clarifications':!isBusy&&window.foundationStopped(run)&&a?.stage===selectedStage&&!a?.error?.reset?'Stopped':!a&&selectedStage==='foundation_exit'&&view.status==='Waiting for implementation & QA'?view.status:operation&&operation.input?.stage===a?.stage?(operation.state==='running'?'In progress':'Queued'):a?.progress?.deliveryDecision?'Your decision':a?.error?.reset?'Reset — ready to redo':a?.stale?'Needs refresh':({approved:'Complete',running:isBusy?'In progress':'Interrupted',pending:isBusy?'Queued':'Not running',failed:'Needs attention',blocked:'Blocked',awaiting_approval:'Awaiting approval'}[a?.status]||'Not started');
 const needsApproval=selectedStage==='architecture'&&selectedAttempt?.status==='awaiting_approval';
 const controls='<div class="foundationProgressActions"><button type="button" class="primary" data-development-planning '+(!view.decision&&(view.tone==='complete'||view.foundationComplete&&view.developmentNotStarted&&!busy)?'':'hidden')+'>'+(view.tone==='complete'?'Review Epics and stories':view.developmentNotStarted?'Start step 4: Prepare development plan':'Continue planning')+'</button><button id="bootstrapRun" class="primary" '+(busy||view.tone==='complete'||view.foundationComplete&&view.developmentNotStarted||needsApproval||view.decision?'hidden':'')+'>'+(view.stopped?'Resume from saved progress':selectedStage==='foundation_exit'?'Check readiness':'Continue')+'</button>'+(selectedStage==='architecture'?'<button type="button" class="primary" data-approve hidden disabled>Approve Architecture</button>':selectedStage==='epic_planning'?'<button type="button" class="primary" data-approve-delivery hidden disabled>Approve plan and continue</button>':'')+(selectedStage==='epic_planning'?'<details class="foundationStageOptions"><summary>Step options</summary>':'')+'<button type="button" data-reset-stage '+(!canReset?'disabled':'')+'>Restart from this step</button>'+(selectedStage==='epic_planning'?'</details>':'')+'</div>';
 const stageMessage=(a,statusView,isBusy)=>{
  if(statusView.stopped)return statusView.detail;
  if(selectedStage==='discovery'&&isBusy&&a?.progress?.discovery?.message)return a.progress.discovery.message;
  if(selectedStage==='foundation_exit'&&statusView.status==='Waiting for implementation & QA')return statusView.detail;
  let message=a?.error?.message||(['running','pending'].includes(a?.status)&&!isBusy?'Select Continue to resume saved progress.':a?.progress?.deliveryDecision?'Review the complete story plan and reporting Epics before continuing.':a?.status==='approved'?'This step is complete.':selectedIndex>statusView.current?'Complete the earlier steps to reach this step.':statusView.detail);
  const missing=message.match(/^Unknown plan dependency (.+)$/);
  return missing?'The plan references a missing task: '+missing[1]+'. Select Continue to try again.':message;
 };
 const selectedMessage=stageMessage(selectedAttempt,view,busy);
 const summary=document.createElement('section');summary.className='foundationProgressCard';
 summary.innerHTML='<header class="foundationProgressHeader"><div><span class="foundationEyebrow">PROJECT FOUNDATION</span><h2>Foundation progress</h2></div><span class="foundationStatus" data-tone="'+view.tone+'">'+esc(view.status)+'</span></header>'+
  '<div class="foundationCurrent" role="status"><span class="foundationCurrentMark" data-tone="'+view.tone+'" aria-hidden="true">'+(view.tone==='complete'?'✓':view.tone==='attention'?'!':view.current+1)+'</span><div class="foundationCurrentContent"><h3>'+esc(view.title)+'</h3><p>'+esc(view.detail)+'</p><button type="button" data-review-delivery '+(!view.decision?'hidden':'')+'>Review planning assumptions</button></div><div class="foundationBackground" data-execution="'+executionState+'" role="status" aria-live="polite"><div class="foundationLiveLine"><span class="foundationWorkIcon" aria-hidden="true"></span><strong data-background-status>'+esc(background)+'</strong></div><small data-background-checked>Last checked '+esc(new Date().toLocaleTimeString())+' · Updates every 5 seconds</small></div></div>'+
  '<div class="foundationProgressCaption"><span>'+view.complete+' of '+stages.length+' steps complete</span><span>'+Math.round(view.complete/stages.length*100)+'%</span></div><progress class="foundationProgressBar" max="'+stages.length+'" value="'+view.complete+'" aria-label="Foundation steps completed"></progress>'+
  '<ol class="foundationSteps">'+stages.map((stage,index)=>{
   const attempt=view.latest[index],done=attempt?.status==='approved'&&!attempt.stale&&!attempt.progress?.deliveryDecision,active=index===view.current&&view.tone!=='complete';
   const state=stepStatus(attempt);
   return '<li data-state="'+(done?'complete':active?'current':'upcoming')+'"'+(active?' aria-current="step"':'')+'><button type="button" class="foundationStepButton" data-foundation-stage="'+stage+'" data-execution="'+(activeOperation?.input?.stage===stage?executionState:'idle')+'" aria-busy="'+(activeOperation?.state==='running'&&activeOperation?.input?.stage===stage)+'" aria-pressed="'+(selectedStage===stage)+'"><span class="foundationStepNumber" aria-hidden="true">'+(done?'✓':index+1)+'</span><div><strong>'+esc(view.labels[index])+'</strong><small>'+esc(state)+'</small></div></button></li>';
  }).join('')+'</ol>';

 if(architectureReviewActive){summary.querySelector('.foundationEyebrow').textContent='FOUNDATION · STEP 3 OF 5';summary.querySelector('h2').textContent='Review the architecture before planning delivery';}
 summary.insertAdjacentHTML('beforeend','<section class="foundationStagePanel" aria-label="Selected Foundation step"><header><h3>Step '+(selectedIndex+1)+': '+esc(view.labels[selectedIndex])+'</h3><span class="foundationSelectedStatus">'+esc(stepStatus(selectedAttempt))+'</span>'+controls+'</header><p class="foundationStageDescription">'+esc(selectedMessage)+'</p><div data-foundation-failures>'+window.foundationFailureHistory(run,selectedStage,esc)+'</div><div data-stage-results></div><div data-readiness-blockers></div><div data-delivery-review></div><div data-reset-confirm hidden><p>Reset '+esc(view.labels[selectedIndex])+' and '+(stages.length-selectedIndex-1)+' later step(s)? Their current approvals and results will no longer be used. This step will start again automatically; published documents and work packages are retained.</p><button type="button" data-confirm-reset>Restart from here</button> <button type="button" data-cancel-reset>Cancel</button></div></section>');
 if(selectedStage!=='architecture'){
  const panel=summary.querySelector('.foundationStagePanel');
  const link=document.createElement('a');link.href='#';link.className='foundationActivityLink';link.textContent='Activity Log';link.dataset.stepActivity='';
  panel.querySelector('header').append(link);
  const dialog=document.createElement('dialog');dialog.className='arHistoryDialog foundationFeedbackActivity';dialog.setAttribute('aria-label',view.labels[selectedIndex]+' activity log');
  dialog.innerHTML='<header class="arHistoryDialogHeader"><div><h2>Activity Log</h2><p>Step '+(selectedIndex+1)+' · '+esc(view.labels[selectedIndex])+'</p></div><button type="button" data-close-activity>Close</button></header><div class="arHistoryDialogBody" data-step-activity-body></div>';
  panel.append(dialog);dialog.querySelector('[data-close-activity]').onclick=()=>dialog.close();
  link.onclick=event=>{event.preventDefault();dialog.querySelector('[data-step-activity-body]').innerHTML=window.foundationFailureHistory(rootMount.foundationRuns?.find(r=>r.id===run.id)||run,selectedStage,esc,{activityLog:true});dialog.showModal();};
 }
 for(const button of summary.querySelectorAll('[data-foundation-stage]'))button.onclick=()=>{
  rootMount.foundationSelectedStage=button.dataset.foundationStage;
  const position={left:window.scrollX,top:window.scrollY};
  void window.renderProjectBootstrap(project,rootMount,{api,esc,snapshot:rootMount.foundationRuns}).then(()=>window.scrollTo?.({...position,behavior:'instant'})).catch(error=>message(error.message));
 };
 summary.querySelector('[data-reset-stage]').onclick=()=>{summary.querySelector('[data-reset-confirm]').hidden=false;summary.querySelector('[data-confirm-reset]').focus();};
 summary.querySelector('[data-cancel-reset]').onclick=()=>{summary.querySelector('[data-reset-confirm]').hidden=true;summary.querySelector('[data-reset-stage]').focus();};
 summary.querySelector('[data-confirm-reset]').onclick=()=>void action(async()=>{
  await api(base+'bootstrap/reset',{runId:run.id,stage:selectedStage});
  window.clearFoundationPlanningCache(project,rootMount);
  delete rootMount.foundationRuns;
  try{return await api(base+'bootstrap/continue',{runId:run.id,automated:true,developmentPlanning:selectedIndex>=3});}
  catch(error){await window.renderProjectBootstrap(project,rootMount,{api,esc});throw error;}
 });
 summary.querySelector('[data-review-delivery]').onclick=()=>{
  if(selectedStage==='epic_planning'){const review=summary.querySelector('[data-delivery-review]');review.scrollIntoView?.({block:'start',behavior:'smooth'});return;}
  rootMount.foundationSelectedStage='epic_planning';
  void window.renderProjectBootstrap(project,rootMount,{api,esc,snapshot:rootMount.foundationRuns}).catch(error=>message(error.message));
 };
 mount.append(summary);
 if(selectedStage==='foundation_exit')summary.querySelector('[data-readiness-blockers]').innerHTML=window.foundationReadinessResults(run,project,esc);
 const updates=document.createElement('div');updates.hidden=true;updates.className='foundationUpdates';
 updates.innerHTML='<span>Updated results are available.</span> <button type="button">Load updated results</button>';
 summary.querySelector('.foundationStagePanel').prepend(updates);
 updates.querySelector('button').onclick=()=>void window.renderProjectBootstrap(project,rootMount,{api,esc,snapshot:rootMount.foundationRuns}).catch(error=>message(error.message));
 const initialReadiness=JSON.stringify(window.foundationReadinessState(run));
 const initialFailures=window.foundationFailureHistory(run,selectedStage,esc);
 let deliveryReviewKey;
 const renderDelivery=async(decision,isActive=busy)=>{
  if(selectedStage!=='epic_planning')return;
  const savedReview=rootMount.foundationApprovedDeliveryReview;
  decision??=window.foundationSavedDeliveryReview(run)||(savedReview?.bootstrapRunId===run.id&&(savedReview.resetEpoch||'')===(window.foundationPlanningEpoch?.(run)||'')?savedReview.decision:null);
  const target=summary.querySelector('[data-delivery-review]'),button=(summary.querySelector('[data-approve-delivery]')||summary.foundationDeliveryApproveButton);
  summary.foundationDeliveryApproveButton=button;
  button.setAttribute?.('data-delivery-locked',String(Boolean(isActive)));
  target.closest?.('.foundationStagePanel')?.classList?.toggle('hasDeliveryPlanReview',Boolean(decision));
  const nextPhase=summary.querySelector('[data-development-planning]');
  if(decision){if(nextPhase)nextPhase.hidden=true;const next=summary.querySelector('#bootstrapRun');if(next)next.hidden=true;}
  const key=decision?decision.runId+':'+decision.revision:'';
  if(key===deliveryReviewKey)return;
  deliveryReviewKey=key;target.foundationDeliveryReviewToken=null;target.innerHTML='';button.hidden=!decision;button.disabled=true;
  summary.querySelector('[data-stage-results]').hidden=Boolean(decision);
  const generalContinue=summary.querySelector('#bootstrapRun');
  if(decision&&generalContinue)generalContinue.hidden=true;
  if(decision)await window.renderFoundationDeliveryReview(project,target,{decision,esc,approveButton:button,failureActivity:window.foundationFailureHistory(run,'epic_planning',esc,{activityLog:true}),onLoadActivity:()=>api(base+'activity?activityType=delivery-review&bootstrapRunId='+encodeURIComponent(run.id)+'&proposalId='+encodeURIComponent(decision.runId)),feedbackDraft:rootMount.foundationDeliveryFeedbackDraft,onFeedback:draft=>{rootMount.foundationDeliveryFeedbackDraft=draft;},onRequestChanges:(feedback,notice)=>action(async()=>{const result=await api(base+'bootstrap/delivery-feedback',{runId:run.id,...feedback});delete rootMount.foundationDeliveryFeedbackDraft;delete rootMount.foundationApprovedDeliveryReview;return result;},notice),onApprove:(save,notice)=>action(()=>window.approveFoundationPlanAndOpenPlanning(save,async()=>{rootMount.foundationApprovedDeliveryReview={bootstrapRunId:run.id,resetEpoch:window.foundationPlanningEpoch?.(run)||'',decision};return window.resumeFoundationProgress(api,base,run,{developmentPlanning:true});}),notice)});
  const published=decision&&run.attempts?.some(a=>a.stage==='epic_planning'&&!a.error?.reset&&a.progress?.delivery?.stories?.some(story=>story.runId===decision.runId));
  if(published){
   button.setAttribute?.('data-delivery-locked','true');button.disabled=true;button.textContent='Plan approved';
   const feedback=target.querySelector('[data-delivery-feedback]');if(feedback)feedback.disabled=true;
   target.querySelector('[data-send-delivery-feedback]')?.setAttribute('disabled','');
   const notice=target.querySelector('[data-delivery-message]');if(notice)notice.textContent='';
  }
  if(decision&&isActive){
   button.setAttribute?.('data-delivery-locked','true');button.disabled=true;button.textContent='Continuing…';
   target.querySelector('[data-send-delivery-feedback]')?.setAttribute('disabled','');
   const feedback=target.querySelector('[data-delivery-feedback]');if(feedback)feedback.disabled=true;
   const notice=target.querySelector('[data-delivery-message]');if(notice)notice.textContent='';
  }
 };

 const continueButton=summary.querySelector('#bootstrapRun');
 summary.querySelector('[data-development-planning]').onclick=()=>{
  if(view.tone==='complete'){document.querySelector('.planningSteps a[href="#planning-step-2"]')?.click();return;}
  rootMount.foundationSelectedStage=stages[Math.max(3,view.current)];
  return action(()=>window.resumeFoundationProgress(api,base,run,{developmentPlanning:true}));
 };
 if(continueButton)continueButton.onclick=()=>void action(()=>window.resumeFoundationProgress(api,base,run,{developmentPlanning:selectedIndex>=3}));
 if(continueButton&&!continueButton.hidden&&selectedAttempt?.status==='failed'&&!selectedAttempt.error?.reset&&!selectedAttempt.stale&&selectedIndex===view.current){
  const review=document.createElement('button');
  review.type='button';review.dataset.reviewModelCall='';review.textContent='Retry with options';
  review.title='Review the next model input or switch models for one call. Saved results are reused.';
  review.onclick=()=>void action(async()=>{
   await api(base+'model-retries');
   return window.resumeFoundationProgress(api,base,run,{developmentPlanning:selectedIndex>=3,reviewAttempt:selectedAttempt.id});
  });
  continueButton.after(review);
 }
 let selectedCandidate;
 if(selectedAttempt&&(!selectedAttempt.error?.reset||selectedStage==='architecture')){
  summary.querySelector('[data-stage-results]').textContent='Loading saved results…';
  let timeout;
  try{
   const configured=window.autoPmTimeoutValues?.savedResults;
   const request=api(base+'bootstrap/candidate?attemptId='+selectedAttempt.id);
   selectedCandidate=configured==null?await request:await Promise.race([request,new Promise((_,reject)=>{timeout=setTimeout(()=>reject(Error('Saved results are taking too long to load. Select this step again to retry.')),configured);})]);
   if(!summary.isConnected)return;
   summary.querySelector('[data-stage-results]').innerHTML=window.foundationStageResults(selectedCandidate,esc);
   const results=summary.querySelector('[data-stage-results]');
   const receipts=Object.entries(selectedCandidate.progress?.publication||{});
   if(selectedStage==='requirements'&&selectedCandidate.status==='awaiting_approval'&&(selectedCandidate.progress?.clarification||selectedCandidate.clarificationQuestions)){
    results.replaceChildren();
   }else if(['requirements','architecture','development_plan'].includes(selectedStage)){
    const current=receipts.length&&selectedCandidate.progress.publicationRevision===selectedCandidate.revision&&!selectedCandidate.stale;
    const pages=current?receipts.map(([title,receipt])=>{
     return '<li>'+outlineLink(receipt.url,title)+'</li>';
    }).join(''):'';
    if(current||['awaiting_approval','approved'].includes(selectedCandidate.status))
     results.insertAdjacentHTML('beforeend','<p>'+ (current?'Outline publication receipt saved for this revision.':'Awaiting Outline publication of this revision.')+'</p>'+(pages?'<ul>'+pages+'</ul>':''));
    if(selectedStage==='development_plan'&&selectedCandidate.status==='approved'){
     results.insertAdjacentHTML('beforeend','<p>Epic and story decomposition requires verified Outline publication. If a saved receipt no longer matches, retry publication to reconcile the current revision.</p><button type="button" data-publish-development>Recheck development plan publication</button>');
     results.querySelector('[data-publish-development]').onclick=()=>void action(()=>api(base+'bootstrap/publish',{attemptId:selectedAttempt.id}));
    }
   }
  }
  catch(error){if(!summary.isConnected)return;summary.querySelector('[data-stage-results]').textContent='Could not load saved results: '+error.message;}
  finally{clearTimeout(timeout);}
 }
 await renderDelivery(view.decision);
 const requirementsAttempt=currentAttempts.find(a=>a.stage==='requirements');
 const clarification=requirementsAttempt?.progress?.clarification;
 const correcting=clarification&&requirementsAttempt.feedback?.decision==='reject';
 let clarificationActive=false;
 if(['requirements','architecture'].includes(selectedStage)&&requirementsAttempt&&!requirementsAttempt.error?.reset&&
   (correcting||['approved','awaiting_approval'].includes(requirementsAttempt.status))&&
   (selectedStage==='requirements'||selectedAttempt?.status!=='approved'&&!busy)){
  const loadCandidate=id=>selectedCandidate?.id===id?selectedCandidate:api(base+'bootstrap/candidate?attemptId='+id);
  const current=await loadCandidate(correcting?clarification.source:requirementsAttempt.id);
  if(!summary.isConnected)return;
  const reviewing=clarification&&requirementsAttempt.status==='awaiting_approval'&&!current.clarificationQuestions;
  if(current.clarificationQuestions||reviewing){
   clarificationActive=true;
   if(selectedStage==='architecture'&&selectedCandidate?.status==='failed'){
    summary.querySelector('[data-stage-results]').innerHTML=window.foundationStageResults({...selectedCandidate,hasClarificationPanel:true},esc);
   }
   const open=document.createElement('button');
   open.type='button';open.textContent='Clarifications Required';open.setAttribute('aria-haspopup','dialog');
   open.dataset.clarificationsRequired='';
   summary.querySelector('[data-reset-stage]').before(open);
   let editor,review;
   const edit=async()=>{
    if(!editor){
     const source=reviewing?await loadCandidate(clarification.source):current;
     if(!summary.isConnected)return;
     const replaces=reviewing?{id:current.id,revision:current.revision}:undefined;
     const previous=reviewing?current.artifacts.find(a=>a.logical_id==='requirements').content.clarifications:[];
     editor=window.foundationConstraintForm(project.id,source,esc,
      (constraintId,question,questionOnly=false)=>api(base+'bootstrap/draft-answer',{attemptId:source.id,revision:source.revision,constraintId,question,questionOnly,replaces}),
      (answers,key,notice)=>action(async()=>{
       const result=await api(base+'bootstrap/answer',{attemptId:source.id,revision:source.revision,answers,replaces});
       rootMount.followUpAttempt=result.id;
       sessionStorage.removeItem(key);
       rootMount.foundationSelectedStage='requirements';
      },notice),{previous,replaces,recheck:current.needsAnswerReview});
     if(correcting){
      const reason=document.createElement('p');reason.textContent=requirementsAttempt.feedback.reason;editor.querySelector('form').prepend(reason);
     }
     mount.append(editor);
    }
    review?.close();
    editor.showModal();void editor.prepareQuestions();
   };
   const showEditor=async()=>{
    open.disabled=true;
    try{await edit();}catch(error){message(error.message);}
    finally{open.disabled=false;}
   };
   if(reviewing&&!current.needsAnswerReview){
    review=window.foundationClarificationReview(current,esc,showEditor,notice=>action(async()=>{
     const identity={attemptId:current.id,revision:current.revision};
     if(current.progress.publicationRevision!==current.revision||!current.progress.publication?.requirements){
      notice.textContent='Publishing the reviewed requirements...';
      try{await api(base+'bootstrap/publish',identity);}
      catch(error){throw Error('Outline publication could not be verified. Your changes are saved. Retry approval to resume. '+error.message);}
     }
     notice.textContent='Saving approval...';
     let result;
     try{result=await api(base+'bootstrap/review',{...identity,decision:'approve',feedbackScope:'stage'});}
     catch(error){throw Error('Approval or continuation could not be confirmed. Retry this revision to resume. '+error.message);}
     rootMount.foundationSelectedStage='architecture';
     return result;
    },notice));
    mount.append(review);
   }
   open.onclick=()=>review?review.showModal():showEditor();
   if(rootMount.followUpAttempt===current.id){delete rootMount.followUpAttempt;open.click();}
  }
  if(clarificationActive||selectedStage==='requirements'&&clarification&&requirementsAttempt.status==='awaiting_approval'){
   continueButton.hidden=true;continueButton.dataset.awaitingClarification='';
   const retry=summary.querySelector('[data-review-model-call]');if(retry)retry.hidden=true;
  }
 }
 const poll=async()=>{
  if(!rootMount.isConnected)return;
  if(rootMount.getAttribute('aria-busy')==='true'){rootMount.foundationPollTimer=setTimeout(poll,(window.autoPmRuntimePolicy?.foundationPollMs ?? 5000));return;}
  try{
   const freshRuns=await api(base+'bootstrap'),freshRun=freshRuns.find(r=>r.id===run.id);
   if(!summary.isConnected||rootMount.getAttribute('aria-busy')==='true')return;
   if(freshRun){
    const freshView=window.foundationProgressView(freshRun),a=freshView.latest[selectedIndex];
    const liveOperation=freshRun.operations?.find(o=>['queued','running'].includes(o.state));
    const active=Boolean(liveOperation);
    const execution=liveOperation?.state||(Array.isArray(freshRun.operations)?'idle':'unknown');
    const resetAllowed=!active&&stages.slice(0,selectedIndex).every((_,i)=>freshView.latest[i]?.status==='approved'&&!freshView.latest[i]?.stale);
    summary.querySelector('.foundationBackground').dataset.execution=execution;
    summary.querySelector('[data-background-status]').textContent=window.foundationBackgroundStatus(freshRun);
    summary.querySelector('[data-background-checked]').textContent='Last checked '+new Date().toLocaleTimeString()+' · Updates every 5 seconds';
    summary.querySelector('.foundationSelectedStatus').textContent=stepStatus(a,active,liveOperation);
    summary.querySelector('.foundationCurrentContent>p').textContent=freshView.detail;
    summary.querySelector('.foundationCurrentContent>h3').textContent=freshView.title;
    summary.querySelector('.foundationStagePanel>p').textContent=stageMessage(a,freshView,active);
    const activityDialog=summary.querySelector('.foundationFeedbackActivity');
    if(activityDialog?.open)activityDialog.querySelector('[data-step-activity-body]').innerHTML=window.foundationFailureHistory(freshRun,selectedStage,esc,{activityLog:true});
    if(selectedStage==='foundation_exit'&&JSON.stringify(window.foundationReadinessState(freshRun))!==initialReadiness)updates.hidden=false;
    if(window.foundationFailureHistory(freshRun,selectedStage,esc)!==initialFailures)updates.hidden=false;
    const decisionLink=summary.querySelector('[data-review-delivery]');decisionLink.hidden=!freshView.decision;
    summary.querySelector('[data-reset-stage]').disabled=!resetAllowed;
    summary.querySelector('[data-confirm-reset]').disabled=!resetAllowed;
    summary.querySelector('[data-development-planning]').hidden=Boolean(freshView.decision||selectedStage==='epic_planning'&&!(summary.querySelector('[data-approve-delivery]')||summary.foundationDeliveryApproveButton).hidden||!(freshView.tone==='complete'||freshView.foundationComplete&&freshView.developmentNotStarted&&!active));
    summary.querySelector('[data-development-planning]').textContent=freshView.tone==='complete'?'Review Epics and stories':freshView.developmentNotStarted?'Start step 4: Prepare development plan':'Continue planning';
    continueButton.textContent=freshView.stopped?'Resume from saved progress':selectedStage==='foundation_exit'?'Check readiness':'Continue';
    continueButton.hidden=Boolean(clarificationActive||selectedStage==='requirements'&&clarification&&requirementsAttempt.status==='awaiting_approval'||active||freshView.tone==='complete'||freshView.foundationComplete&&freshView.developmentNotStarted||freshView.decision||selectedIndex!==freshView.current||selectedStage==='epic_planning'&&!(summary.querySelector('[data-approve-delivery]')||summary.foundationDeliveryApproveButton).hidden||selectedStage==='architecture'&&a?.status==='awaiting_approval');
    summary.querySelector('.foundationProgressBar').value=freshView.complete;
    const captions=summary.querySelectorAll('.foundationProgressCaption span');
    captions[0].textContent=freshView.complete+' of '+stages.length+' steps complete';captions[1].textContent=Math.round(freshView.complete/stages.length*100)+'%';
    for(const [index,button] of [...summary.querySelectorAll('[data-foundation-stage]')].entries()){
     button.dataset.execution=liveOperation?.input?.stage===stages[index]?execution:'idle';
     button.setAttribute('aria-busy',String(liveOperation?.state==='running'&&liveOperation?.input?.stage===stages[index]));
     const attempt=freshView.latest[index],done=attempt?.status==='approved'&&!attempt.stale&&!attempt.progress?.deliveryDecision;
     const li=button.closest('li');li.dataset.state=done?'complete':index===freshView.current?'current':'upcoming';
     if(index===freshView.current&&freshView.tone!=='complete')li.setAttribute('aria-current','step');else li.removeAttribute('aria-current');
     button.querySelector('.foundationStepNumber').textContent=done?'✓':String(index+1);
     button.querySelector('small').textContent=stepStatus(attempt,active,liveOperation);
    }
    if(a&&!a.error?.reset){
     const freshCandidate=await api(base+'bootstrap/candidate?attemptId='+a.id);
     if(!summary.isConnected||rootMount.getAttribute('aria-busy')==='true')return;
     if(selectedStage==='architecture'){
      const approval=summary.querySelector('[data-approve]');
      const currentDraft=selectedCandidate?.revision===freshCandidate.revision&&Boolean(rootMount.querySelector('.architectureReview'));
      approval.hidden=!currentDraft||a.status!=='awaiting_approval';approval.disabled=approval.hidden;
      if(!currentDraft)summary.querySelector('.foundationStagePanel>p').textContent='A new architecture draft is ready. Select Design the architecture above to review it.';
     }else if(freshCandidate.revision!==selectedCandidate?.revision){
      updates.hidden=false;
     }
    }
    run=freshRun;rootMount.foundationRuns=freshRuns;
    const currentReview=freshView.decision||window.foundationSavedDeliveryReview(freshRun);
    const currentKey=currentReview?currentReview.runId+':'+currentReview.revision:'';
    if(selectedStage==='epic_planning'&&currentKey!==deliveryReviewKey){
     updates.hidden=false;(summary.querySelector('[data-approve-delivery]')||summary.foundationDeliveryApproveButton).disabled=true;
    }
    if(active){const approval=summary.querySelector('[data-approve-delivery]')||summary.foundationDeliveryApproveButton;approval?.setAttribute('data-delivery-locked','true');approval?.setAttribute('disabled','');}
   }
  }catch(error){summary.querySelector('[data-background-status]').textContent='Status unavailable — retrying: '+error.message;}
  finally{if(summary.isConnected)rootMount.foundationPollTimer=setTimeout(poll,(window.autoPmRuntimePolicy?.foundationPollMs ?? 5000));}
 };

 rootMount.foundationPollTimer=setTimeout(poll,(window.autoPmRuntimePolicy?.foundationPollMs ?? 5000));
 for(const attempt of currentAttempts.filter(a=>!a.error?.reset&&a.stage===selectedStage&&
   (a.stage==='architecture'||a.status==='awaiting_approval'&&!a.progress?.clarification&&
    !(clarificationActive&&a.stage==='requirements')&&(!automated||project.content?.foundationExecution)))){
  const candidate=selectedCandidate||await api(base+'bootstrap/candidate?attemptId='+attempt.id),review=document.createElement('section');
  if(!summary.isConnected)return;
  candidate.status??=attempt.status;
  if(attempt.stage==='architecture'){
   review.className='architectureReview';review.dataset.reviewRevision=candidate.revision;
   let history=rootMount.architectureHistoryCache?.projectId===project.id?rootMount.architectureHistoryCache.value:{entries:[]},historyError=null;
   try{const loaded=await api(base+'bootstrap/history');if(!Array.isArray(loaded?.entries))throw Error('Invalid history response');history=loaded;rootMount.architectureHistoryCache={projectId:project.id,value:loaded};}catch(error){historyError=error.message;}
   if(!summary.isConnected)return;
   review.innerHTML=window.architectureReviewDocument(candidate,project,{esc,automated,history,historyError});
   review.querySelector('[data-activity-log]').insertAdjacentHTML('beforeend',window.foundationFailureHistory(run,'architecture',esc,{activityLog:true}));
   if(project.content?.foundationExecution){const coverage=document.createElement('section');review.append(coverage);await window.foundationCoverageEditor(project,coverage,{api,esc,manifest:candidate.artifacts.find(a=>a.logical_id==='stack-manifest')});}
   window.offerApprovedChanges?.(project.id,review.querySelector('[data-reason]'));
   const feedback=review.querySelector('[data-reason]'),notice=review.querySelector('[data-review-message]');
   if(rootMount.foundationFeedbackDraft?.revision===candidate.revision&&!feedback.disabled)feedback.value=rootMount.foundationFeedbackDraft.value;
   const historyDialog=document.createElement('dialog');historyDialog.className='arHistoryDialog';historyDialog.setAttribute('aria-label','Architecture activity details');review.append(historyDialog);
   review.querySelector('[data-activity-log]').onkeydown=event=>{if(event.key==='Enter'||event.key===' '){const entry=event.target.closest('[data-history-details]');if(entry){event.preventDefault();entry.click();}}};
   review.querySelector('[data-activity-log]').onclick=event=>{
    const button=event.target.closest('[data-history-details]');if(!button)return;
    const entry=history.entries.find(e=>String(e.id)===button.dataset.historyDetails);if(!entry)return;
    historyDialog.innerHTML=window.architectureActivityDetails(entry,esc);historyDialog.querySelector('[data-close-history]').onclick=()=>historyDialog.close();historyDialog.showModal();
   };
   const perform=fn=>action(fn,notice);
   const requireFeedback=()=>{
    if(feedback.value.trim())return true;
    notice.textContent='Explain what needs to change in the feedback field before requesting a revision.';notice.hidden=false;
    feedback.setAttribute('aria-invalid','true');feedback.focus();return false;
   };
   let requestKey;
  feedback.oninput=()=>{requestKey=null;feedback.removeAttribute('aria-invalid');notice.hidden=true;};
   const choice=review.querySelector('[data-pattern-choice]'),scope=review.querySelector('[data-revision-scope]');
   const updateRevision=()=>{
    const send=review.querySelector('[data-reject]'),label=scope.value==='reassess'?'Send feedback and request reassessment':'Send feedback';send.setAttribute('aria-label',label);send.title=label;
    notice.hidden=true;feedback.removeAttribute('aria-invalid');
   };
   scope.onchange=updateRevision;
   if(choice)choice.onchange=()=>{scope.value=choice.value?'alternative':'architecture';updateRevision();};
   const requestRevision=()=>{
    if(!requireFeedback())return;
    const profileId=scope.value==='alternative'?choice?.value:null;
    if(scope.value==='alternative'&&!profileId){notice.textContent='Choose an alternative approach before requesting this revision.';notice.hidden=false;choice.focus();return;}
    void perform(async()=>{
     const submitted=feedback.value;
     await api(base+'bootstrap/review',{attemptId:attempt.id,revision:candidate.revision,decision:'reject',reason:submitted.trim(),feedbackScope:scope.value==='documentation'?'documentation':'stage',...(profileId?{patternOverride:{profileId}}:{})});
     // A successful review consumes only the draft that was submitted.
     if(feedback.value===submitted)feedback.value='';
     const draft=rootMount.foundationFeedbackDraft;
     if(draft?.revision===candidate.revision&&draft.value===submitted)delete rootMount.foundationFeedbackDraft;
     if(run.intake?.automation!=='document-driven')await api(base+'bootstrap/stage',{runId:run.id,stage:'architecture',resumeAttempt:attempt.id,requestKey:crypto.randomUUID()});
    });
   };
   review.querySelector('[data-reject]').onclick=requestRevision;
   const approveButton=summary.querySelector('[data-approve]');
   approveButton.disabled=candidate.status!=='awaiting_approval';
   approveButton.hidden=candidate.status!=='awaiting_approval';
   if(candidate.status==='approved')approveButton.textContent='Architecture approved';
   approveButton.onclick=()=>void perform(async()=>{
    const isPublished=candidate.progress?.publicationRevision===candidate.revision&&Boolean(Object.keys(candidate.progress?.publication||{}).length);
    if(!isPublished){
     await api(base+'bootstrap/publish',{attemptId:attempt.id});
     const latest=await api(base+'bootstrap/candidate?attemptId='+attempt.id);
     if(latest.revision!==candidate.revision)throw Error('The architecture changed while publishing. Refresh and review the current draft before approving.');
     if(latest.progress?.publicationRevision!==candidate.revision||!Object.keys(latest.progress?.publication||{}).length)throw Error('The review documents could not be published. Refresh status and try approval again.');
    }
    return api(base+'bootstrap/review',{attemptId:attempt.id,revision:candidate.revision,decision:'approve',reason:'',feedbackScope:'stage'});
   });
   updateRevision();
   const tabs=[...review.querySelectorAll('[data-review-tab]')];
   const selectSection=key=>{
    for(const tab of tabs){
     const active=tab.dataset.reviewTab===key;
     tab.setAttribute('aria-selected',String(active));tab.tabIndex=active?0:-1;
     review.querySelector('[data-review-section="'+tab.dataset.reviewTab+'"]').hidden=!active;
    }
   };
   for(const [index,tab] of tabs.entries()){
    tab.onclick=()=>selectSection(tab.dataset.reviewTab);
    tab.onkeydown=event=>{
     let next;
     if(event.key==='ArrowRight')next=(index+1)%tabs.length;
     else if(event.key==='ArrowLeft')next=(index+tabs.length-1)%tabs.length;
     else if(event.key==='Home')next=0;
     else if(event.key==='End')next=tabs.length-1;
     else return;
     event.preventDefault();selectSection(tabs[next].dataset.reviewTab);tabs[next].focus();
    };
   }
   selectSection(tabs.some(tab=>tab.dataset.reviewTab===activeReviewSection)?activeReviewSection:'proposal');
   review.querySelector('[data-revision-options]').onclick=()=>{selectSection('rationale');const target=review.querySelector('.arRevisionOptions');target.querySelector('select').focus({preventScroll:true});target.scrollIntoView({behavior:'smooth',block:'nearest'});};
   const designFeedback=review.querySelector('[data-design-feedback]');
   if(designFeedback)designFeedback.onclick=()=>{
    scope.value='architecture';updateRevision();
    const request='Define the interface design language: layout, visual style, typography and interaction conventions, and explain how it supports the product requirements.';
    feedback.value=feedback.value.trim()?feedback.value.trim()+'\n\n'+request:request;
    feedback.focus();feedback.scrollIntoView({behavior:'smooth',block:'center'});
   };
  }else{
   review.innerHTML='<h2>Review '+heading(attempt.stage)+'</h2><button data-publish>Publish documentation for review</button><label>Review feedback<textarea data-reason></textarea></label><button data-approve>Approve this revision</button><button data-reject>Request changes</button>'+candidate.artifacts.map(a=>'<details><summary>'+esc(a.logical_id)+'</summary><pre>'+esc(JSON.stringify(a.content,null,2))+'</pre></details>').join('');
   if(automated&&candidate.progress?.publicationRevision===candidate.revision)review.querySelector('[data-publish]').hidden=true;
   review.querySelector('[data-publish]').onclick=()=>void action(()=>api(base+'bootstrap/publish',{attemptId:attempt.id}));
   window.offerApprovedChanges?.(project.id,review.querySelector('[data-reason]'));
   for(const decision of ['approve','reject'])review.querySelector('[data-'+decision+']').onclick=()=>void action(async()=>{
    const result=await api(base+'bootstrap/review',{attemptId:attempt.id,revision:candidate.revision,decision,reason:review.querySelector('[data-reason]').value,feedbackScope:'stage'});
    if(candidate.progress?.clarification&&decision==='approve')rootMount.foundationSelectedStage='architecture';
    return result;
   });
  }
  mount.append(review);
  const impactPage=candidate.artifacts.find(a=>a.logical_id==='foundation-documentation')?.content?.pages?.['Foundation Impact'];
  if(attempt.stage==='architecture'&&impactPage){
   const section=document.createElement('details'),label=document.createElement('summary'),body=document.createElement('pre');
   label.textContent='Foundation impact';
   body.textContent=impactPage.split('\nReview fingerprint ')[0].replace(/^# Foundation impact\s*/,'');
   body.style.whiteSpace='pre-wrap';body.style.overflowWrap='anywhere';
   section.append(label,body);review.before(section);
  }
  if(attempt.stage==='architecture'){rootMount.architectureResizeCleanup=window.bindArchitectureReviewResize(review);const log=review.querySelector('[data-activity-log]');log.scrollTop=0;}
 }
 for(const attempt of run.attempts.filter(a=>a.stage===selectedStage&&a.stage==='architecture'&&a.status==='approved'&&!a.superseded&&!a.progress?.approvedPublicationRevision)){
  const candidate=await api(base+'bootstrap/candidate?attemptId='+attempt.id);
  if(!summary.isConnected)return;
  if(candidate.artifacts.some(a=>a.logical_id==='architecture-pattern-recommendation')){
   const section=document.createElement('section');section.innerHTML='<h3>Approved architecture</h3><p>The decision is recorded. Publish the approved rendition to Outline.</p><button data-publish-approved>Publish approved architecture</button>';
   section.querySelector('[data-publish-approved]').onclick=()=>void action(()=>api(base+'bootstrap/publish',{attemptId:attempt.id}));mount.append(section);
  }
 }
 if(currentAttempts.some(a=>a.status==='blocked')){
  const blockers=await api(base+'blockers');
  if(!summary.isConnected)return;
  for(const question of blockers.questions.filter(q=>q.scope?.system==='bootstrap'&&['open','partial'].includes(q.state))){
   const form=document.createElement('form'),options=question.decision_options||{};
   form.innerHTML='<h2>'+esc(question.question)+'</h2><p>'+esc(question.reason)+'</p>'+(options.alternatives||[]).map(o=>'<label><input type="radio" name="choice" value="'+esc(o.id)+'">'+esc(o.label)+(options.recommended===o.id?' (Recommended)':'')+' — '+esc(o.tradeoff)+'</label>').join('')+'<label>Your answer<textarea name="answer"></textarea></label><button>Confirm and publish answer</button>'+(options.kind==='decision'?'<button type="button" data-delegate>Let AI decide</button>':'');
   form.onsubmit=event=>{event.preventDefault();const data=new FormData(form),choice=(options.alternatives||[]).find(o=>o.id===data.get('choice'));void action(()=>api(base+'bootstrap/answer',{question_id:question.id,answer:data.get('answer')||choice?.label}));};
   const delegate=form.querySelector('[data-delegate]');if(delegate)delegate.onclick=()=>void action(()=>api(base+'bootstrap/delegate',{question_id:question.id,key:crypto.randomUUID()}));mount.append(form);
  }
 }
 const followups=await api(base+'recon-followups');
 if(!summary.isConnected)return;
 for(const followup of followups.filter(f=>f.evidence?.origin==='architecture')){
  const section=document.createElement('section');
  section.innerHTML='<h2>Architecture gap follow-up</h2><p>'+esc(followup.evidence.reason)+'</p><p>'+esc(followup.rationale)+'</p>';
  if(followup.result_ref?.next==='bootstrap_revision_review'){
   section.insertAdjacentHTML('beforeend','<p>Corrective generation retains the normal publication and approval gates. For repository drift, refresh and approve discovery and requirements first.</p><button data-correct>Generate corrective Architecture candidate</button>');
   section.querySelector('[data-correct]').onclick=()=>void action(()=>api(base+'bootstrap/stage',{runId:run.id,stage:'architecture',requestKey:crypto.randomUUID(),reconFollowupId:followup.result_ref.id}));
  }else if(!followup.result_ref){
   section.insertAdjacentHTML('beforeend','<form><label>Per-gap review notes<textarea name="notes" required maxlength="2000"></textarea></label><button value="approve">Approve corrective follow-up</button><button value="reject">Reject follow-up</button></form>');
   section.querySelector('form').onsubmit=event=>{event.preventDefault();const notes=new FormData(event.currentTarget).get('notes');void action(()=>api(base+'review-recon-followup',{decisionId:followup.id,approve:event.submitter.value==='approve',notes}));};
  }
  mount.append(section);
 }
 for(const attempt of run.attempts.filter(a=>a.stage===selectedStage&&a.stage==='foundation_exit'&&a.status==='failed'&&!a.error?.reset&&!a.error?.supersededInputs)){
  const candidate=await api(base+'bootstrap/candidate?attemptId='+attempt.id),validation=candidate.artifacts.find(a=>a.logical_id==='foundation-validation');
  if(!validation)continue;
  const waiver=document.createElement('form'),failed=validation.content.checks.filter(c=>c.required&&!c.passed);
  waiver.innerHTML='<h2>Foundation validation evidence</h2><pre>'+esc(JSON.stringify(validation.content,null,2))+'</pre><h3>Audited override</h3><p>Failed checks remain visible. Every overridden mandatory check requires an explicit selection and reason.</p>'+failed.map(c=>'<label><input type="checkbox" name="checks" value="'+esc(c.id)+'">Override '+esc(c.id)+'</label>').join('')+'<label>Reason<textarea name="reason" required></textarea></label><button>Record override and complete Foundation</button>';
  waiver.onsubmit=event=>{event.preventDefault();const data=new FormData(waiver);void action(()=>api(base+'bootstrap/override',{attemptId:attempt.id,checks:data.getAll('checks'),reason:data.get('reason')}));};mount.append(waiver);
 }
};

// Shared Enterprise Guidelines and Foundation navigation, including the mobile selector.
window.guideNavigation=function(fields,label){
 const layout=document.createElement('div');
 layout.className='guideLayout';
 layout.innerHTML='<nav></nav><div class="guidePages"></div>';
 const nav=layout.querySelector('nav'),pages=layout.querySelector('.guidePages');
 const sections=new Map();
 fields.prepend(layout);
 const mobile=document.createElement('select');
 mobile.setAttribute('aria-label',label);
 nav.setAttribute('aria-label',label+'s');
 nav.append(mobile);
 const select=key=>{
  mobile.value=key;
  for(const [id,{tab,page}] of sections){
   page.hidden=page!==sections.get(key).page;
   tab.setAttribute('aria-pressed',String(id===key));
  }
  sections.get(key).activate?.();
  pages.scrollTop=0;
 };
 mobile.onchange=()=>select(mobile.value);
 function add(key,title,page,activate){
  const tab=document.createElement('button');
  tab.type='button';tab.textContent=title;nav.append(tab);
  mobile.add(new Option(title,key));
  if(!page.parentElement)pages.append(page);
  sections.set(key,{tab,page,activate});
  tab.onclick=()=>select(key);
  return tab;
 }
 return {add,select};
};

window.foundationClarificationReview=function(candidate,esc,edit,approve){
 const content=candidate.artifacts.find(a=>a.logical_id==='requirements').content;
 const panel=document.createElement('dialog');
 panel.className='projectGuidelines foundationClarifications';
 panel.setAttribute('aria-labelledby','answerReviewTitle');
 const changes=content.clarifications.filter(a=>!a.followUp).map(a=>{
  const rule=content.architectureConstraints.find(r=>r.id===a.id);
  const source=rule.sourceConstraintIndexes.map(i=>content.constraints[i]).join(' ');
  const previous=content.clarifications.filter(item=>item.id===a.id&&item.followUp);
  const history=previous.length?'<details><summary>Previous answers</summary>'+previous.map(item=>'<p>'+esc(item.question)+'</p><p>'+esc(item.response)+'</p>').join('')+'</details>':'';
  const effect=rule.kind==='implementation_requirement'?'':rule.kind==='forbid_serverless'?'Serverless deployment is excluded.':
   (rule.kind.startsWith('require_')?'Required':'Excluded')+' '+rule.kind.split('_').at(-1)+' - '+rule.value.replaceAll('_',' ');
  return '<div class="guidePage"><h3>'+esc(a.question||source)+'</h3><div class="guideExample"><strong>Requirement</strong><p>'+esc(source)+'</p></div><p class="answerText">'+esc(a.response)+'</p>'+history+(!effect?'':'<p><b>'+esc(effect)+'</b></p>')+'</div>';
 }).join('');
 panel.innerHTML='<header><h2 id="answerReviewTitle">Review changes</h2><div class="guideTools"><button type="button" class="guideGenerate" data-edit>Edit answers</button><button type="button" class="primary" data-confirm>Approve and continue</button></div><button type="button" data-close aria-label="Close">&times;</button></header>'+
  '<div class="guidelinesContent"><div class="guidePages">'+changes+'</div><div class="settingsSaveBar"><p role="status" tabindex="-1">Approval publishes this Requirements revision to Outline and continues architecture design.</p></div></div>';
 const notice=panel.querySelector('[role=status]'),buttons=panel.querySelectorAll('button');
 panel.querySelector('[data-close]').onclick=()=>panel.close();
 panel.querySelector('[data-edit]').onclick=async()=>{
  try{await edit();}catch(error){notice.textContent=error.message;}
 };
 panel.querySelector('[data-confirm]').onclick=async()=>{
  buttons.forEach(b=>b.disabled=true);
  try{await approve(notice);}finally{buttons.forEach(b=>b.disabled=false);}
 };
 return panel;
};
window.foundationConstraintForm=function(projectId,source,esc,generate,confirm,{previous=[],replaces,recheck=false}={}){
 const content=source.artifacts.find(a=>a.logical_id==='requirements').content;
 const key=['foundation-constraints',projectId,source.id,source.revision,...(replaces?[replaces.revision]:[])].join('/');
 const saved=JSON.parse(sessionStorage.getItem(key)||'[]');
 const panel=document.createElement('dialog');
 panel.className='projectGuidelines foundationClarifications';
 panel.setAttribute('aria-labelledby','constraintHeading');
 panel.innerHTML='<header><h2 id="constraintHeading">Clarifications Required</h2><div class="guideTools"><button type="button" class="guideGenerate" data-bulk>Generate remaining answers with LLM</button><button type="submit" class="primary" form="foundationAnswers">Review changes</button></div><button type="button" data-close aria-label="Close">&times;</button></header>'+
  '<form id="foundationAnswers" class="guidelinesContent" novalidate><div class="settingsFields"></div><div class="settingsSaveBar"><p role="status" tabindex="-1">Review your answers before approving the revised requirements.</p></div></form>';
 const form=panel.querySelector('form'),bulk=panel.querySelector('[data-bulk]'),approve=panel.querySelector('[type=submit]'),notice=form.querySelector('[role=status]');
 panel.querySelector('[data-close]').onclick=()=>panel.close();
 const {add,select}=window.guideNavigation(form.querySelector('.settingsFields'),'Question reference');
 const rows=source.clarificationQuestions.map(({id,label,question,resumeAnswer},index)=>{
  const rule=content.architectureConstraints.find(r=>r.id===id);
  const field=document.createElement('div'),draft=saved.find(item=>item.id===id);
  field.className='guidePage';
  const sources=rule.sourceConstraintIndexes.map(i=>content.constraints[i]);
  const evidence=content.requirements.filter(r=>rule.requirementIds.includes(r.id));
  const history=(content.clarifications||[]).filter(a=>a.id===id);
  const text=sources.join(' ')||rule.value;
  field.innerHTML='<h3></h3><div class="guideExample"><strong>Requirement</strong><p>'+esc(text)+'</p>'+
   '<details><summary>Evidence and rationale</summary><p>'+esc(rule.rationale)+'</p>'+
   evidence.map(r=>'<p><b>'+esc(r.id)+'</b> '+esc(r.text)+'</p><ul>'+r.acceptance.map(t=>'<li>'+esc(t)+'</li>').join('')+'</ul>').join('')+'</details></div>'+
   (history.length?'<details><summary>Previous answers</summary>'+history.map(a=>'<p><b>'+esc(a.question||'Previous answer')+'</b></p><p>'+esc(a.response)+'</p>').join('')+'</details>':'')+
   '<div class="guideTools"><label for="constraintAnswer'+index+'">Answer</label><button type="button" class="guideGenerate">Generate with LLM</button></div>'+
   '<textarea id="constraintAnswer'+index+'" rows="7" required></textarea>';
  const tab=add(id,label,field),heading=field.querySelector('h3');
  const response=field.querySelector('textarea'),button=field.querySelector('button');
  const prior=previous.findLast(a=>a.id===id);
  response.value=draft?.response??prior?.response??resumeAnswer??'';
  // A pre-upgrade blank draft may still refer to the discarded duplicate question.
  if(resumeAnswer&&draft?.question!==question&&!response.value.trim())response.value=resumeAnswer;
  const prompt=question||draft?.question||(!recheck&&prior?.question);
  heading.textContent=prompt||'Which business conditions must be met?';
  if(recheck&&prior){
   const warning=document.createElement('p');
   warning.textContent='The saved draft needs clarification. Confirm the mandatory conditions and remove any unconfirmed proposals before continuing.';
   field.querySelector('.guideTools').before(warning);
  }
  const row={field,tab,button,response,heading,id,label,edits:0,needsQuestion:!prompt,
   read:()=>({id,question:heading.textContent,response:response.value})};
  response.oninput=()=>{row.edits++;response.setCustomValidity('');};
  button.onclick=()=>fill([row],false);
  return row;
 });
 select(rows[0].id);
 let pending=false;
 const answers=()=>rows.map(row=>row.read());
 function update(){
  bulk.disabled=pending||rows.every(row=>row.response.value.trim());
  approve.disabled=pending;
  for(const row of rows){
   row.button.disabled=pending;
   row.tab.classList.toggle('hasGuidance',!!row.response.value.trim());
  }
 }
 function save(){
  const drafts=rows.map(row=>row.needsQuestion?{id:row.id,response:row.response.value}:row.read());
  sessionStorage.setItem(key,JSON.stringify(drafts));update();
 }
 panel.prepareQuestions=async()=>{
  if(pending)return;
  pending=true;update();
  for(const row of rows)if(row.needsQuestion)row.response.readOnly=true;
  try{
   for(const row of rows){
    if(!panel.isConnected||!panel.open)break;
    if(!row.needsQuestion)continue;
    row.heading.setAttribute('aria-busy','true');row.heading.textContent='Preparing question...';row.response.readOnly=true;
    try{
     const result=await generate(row.id,undefined,true);
     if(!panel.isConnected)return;
     row.heading.textContent=result.response;
     row.needsQuestion=false;
    }catch(error){
     row.heading.textContent='Which business conditions must be met?';notice.hidden=false;notice.textContent=error.message;
    }finally{row.response.readOnly=false;row.heading.removeAttribute('aria-busy');}
   }
  }finally{pending=false;for(const row of rows)row.response.readOnly=false;if(panel.isConnected)save();}
 };
 async function fill(selection,onlyBlank){
  if(pending)return;
  pending=true;update();notice.hidden=true;
  const failures=[];
  try{
   for(const row of selection){
    if(!panel.isConnected||!panel.open)break;
    if(onlyBlank&&row.response.value.trim())continue;
    const edits=row.edits;
    row.button.textContent='Generating\u2026';
    try{
     const result=await generate(row.id,row.heading.textContent);
     if(!panel.isConnected||row.edits!==edits||onlyBlank&&row.response.value.trim())continue;
     row.response.value=result.response;row.response.setCustomValidity('');save();
    }catch(error){failures.push(row.label+' - '+error.message);}
    finally{row.button.textContent='Generate with LLM';}
   }
  }finally{
   pending=false;update();
   if(failures.length){notice.textContent=failures.join(' ');notice.hidden=false;}
  }
 }
 bulk.onclick=()=>fill(rows.filter(row=>!row.response.value.trim()),true);
 form.oninput=save;
 form.onsubmit=event=>{
  event.preventDefault();
  if(pending)return;
  for(const row of rows){
   if(!row.response.value.trim())row.response.setCustomValidity('Enter an answer.');
   const invalid=row.field.querySelector(':invalid');
   if(invalid){
    if(row.field.hidden)row.tab.click();
    invalid.reportValidity();return;
   }
  }
  pending=true;update();
  for(const row of rows)row.response.readOnly=true;
  notice.hidden=false;notice.textContent='Checking answers against the requirements...';
  void confirm(answers(),key,notice).finally(()=>{
   pending=false;update();
   for(const row of rows)row.response.readOnly=false;
  });
 };
 update();
 return panel;
};
