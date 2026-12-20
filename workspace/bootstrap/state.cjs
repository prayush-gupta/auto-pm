'use strict';
const {randomUUID}=require('node:crypto');
const {hash,transaction}=require('../planning-modes.cjs');
const stages=['discovery','requirements','architecture','development_plan','epic_planning','foundation_exit'];
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
function intake(input){
 if(!input||typeof input!=='object'||Array.isArray(input))throw Error('Bootstrap intake required');
 const result={};
 for(const key of ['name','brief','objectives','repository','constraints','technologyPreferences','deployment','destination','automation']){
  if(input[key]===undefined)continue;
  if(typeof input[key]!=='string'||input[key].length>20000)throw Error('Invalid intake field: '+key);
  result[key]=input[key].trim();
 }
 if(input.useSharedFoundation!==undefined){
  if(typeof input.useSharedFoundation!=='boolean')throw Error('Invalid shared Foundation selection');
  if(input.useSharedFoundation)result.useSharedFoundation=true;
 }
 if(result.automation&&result.automation!=='document-driven')throw Error('Invalid Bootstrap automation mode');
 if(!result.brief&&result.automation!=='document-driven')throw Error('Project brief required');
 if(result.automation==='document-driven')result.brief||='Derive the project requirements and architecture from the linked Outline documentation.';
 return result;
}
async function start(pool,projectId,key,input){
 if(!uuid.test(projectId)||!uuid.test(key))throw Error('Project and request UUID required');
 const value=intake(input),digest=hash(value),db=await pool.connect();
 try{return await transaction(db,async()=>{
  const project=await db.query('SELECT * FROM pm_workspace.features WHERE id=$1 FOR UPDATE',[projectId]);
  if(!project.rowCount)throw Error('Unknown project');
  const prior=(await db.query('SELECT * FROM pm_planning.bootstrap_runs WHERE project_id=$1 AND request_key=$2',[projectId,key])).rows[0];
  if(prior){if(prior.input_hash!==digest)throw Error('Bootstrap key reused with different intake');return prior;}
  // A retained request may replay, but new runs cannot opt into a legacy producer.
  if(value.useSharedFoundation)throw Error('Manual Foundation selection has been retired. Reload the Feature.');
  const active=(await db.query("SELECT id FROM pm_planning.bootstrap_runs WHERE project_id=$1 AND lifecycle<>'active' LIMIT 1",[projectId])).rows[0];
  if(active)throw Error('Resume the existing Bootstrap run: '+active.id);
  const id=randomUUID(),p=project.rows[0];
  if(value.name)p.name=value.name.slice(0,160);
  p.content.bootstrap??={};p.content.bootstrap.runId=id;
  delete p.content.bootstrap.useSharedFoundation;
  if(p.content.bootstrap.approvedArtifacts)delete p.content.bootstrap.approvedArtifacts['shared-foundation-prerequisite'];
  await require('../journey.cjs').save(db,p,'user','Started Project Bootstrap',{runId:id});
  return (await db.query('INSERT INTO pm_planning.bootstrap_runs(id,project_id,request_key,input_hash,intake) VALUES($1,$2,$3,$4,$5) RETURNING *',[id,projectId,key,digest,value])).rows[0];
 });}finally{db.release();}
}
async function inspect(pool,projectId){
 const runs=(await pool.query(`SELECT r.*,coalesce((SELECT jsonb_agg(to_jsonb(a) ORDER BY a.created_at,a.stage,a.attempt)
 FROM pm_planning.bootstrap_attempts a WHERE a.run_id=r.id),'[]'::jsonb) AS attempts
 FROM pm_planning.bootstrap_runs r WHERE project_id=$1 ORDER BY created_at DESC`,[projectId])).rows;
 const operations=(await pool.query("SELECT id,state,input,started_at,dispatch_after,result FROM pm_workspace.lifecycle_operations WHERE project=$1 AND kind='project-bootstrap' ORDER BY (state IN ('queued','running')) DESC,dispatch_after DESC LIMIT 30",[projectId])).rows;
 for(const run of runs){
  run.operations=operations.filter(o=>o.input?.runId===run.id);
  // A delivery worker can outlive its Foundation caller. Project the saved
  // child outcome so an admission race cannot mask the actual recovery action.
  const delivery=(await pool.query(`SELECT child.id,child.state,child.revision,child.progress,a.attempt_id
   FROM pm_planning.bootstrap_artifacts a JOIN pm_planning.bootstrap_attempts owner ON owner.id=a.attempt_id
   JOIN pm_proposal.runs child ON child.parent::text=a.content->>'proposalId'
   WHERE owner.run_id=$1 AND a.logical_id='epic-plan' AND child.stage='consolidation'
   AND NOT(child.snapshot ? 'foundationReset') ORDER BY owner.attempt DESC,a.version DESC,child.created_at DESC LIMIT 1`,[run.id])).rows[0];
  if(delivery)run.deliveryPlanning=delivery;
  const attempt=[...run.attempts].reverse().find(a=>!['approved','superseded'].includes(a.status))||run.attempts.at(-1);
  run.workflow=require('../planning-v2/workflow-contract.cjs').projectStatus({attempt,operation:run.operations.find(o=>['queued','running'].includes(o.state))});
 }
 for(const run of runs)for(const attempt of run.attempts)if(['approved','failed','blocked','awaiting_approval'].includes(attempt.status)){
  try{await fresh(pool,projectId,attempt.id);attempt.stale=false;}catch(error){attempt.stale=true;attempt.staleReason=error.message;}
  attempt.superseded=run.attempts.some(other=>other.stage===attempt.stage&&other.attempt>attempt.attempt&&other.status==='approved');
 }
 return runs;
}
// Internal orchestration primitive. The caller supplies an existing lifecycle operation;
// this module never starts jobs or publishes externally.
async function attempt(pool,projectId,runId,stage,operationId,inputs,resumeAttempt){
 if(!stages.includes(stage)||![projectId,runId,operationId].every(id=>uuid.test(id)))throw Error('Invalid stage identity');
 const digest=hash(inputs),db=await pool.connect();
 try{return await transaction(db,async()=>{
  await require('./ownership-context.cjs').getStore()?.beforeSave?.(db);
  const run=(await db.query('SELECT * FROM pm_planning.bootstrap_runs WHERE id=$1 AND project_id=$2 FOR UPDATE',[runId,projectId])).rows[0];
  if(!run)throw Error('Unknown Bootstrap run');
  const operation=(await db.query('SELECT id FROM pm_workspace.lifecycle_operations WHERE id=$1 AND project=$2',[operationId,projectId])).rows[0];
  if(!operation)throw Error('Stage requires a project-owned lifecycle operation');
  const previous=(await db.query('SELECT * FROM pm_planning.bootstrap_attempts WHERE run_id=$1 ORDER BY attempt DESC',[runId])).rows;
  const replay=previous.find(row=>row.operation_id===operationId);
  if(replay){if(replay.stage!==stage||replay.input_hash!==digest)throw Error('Stage operation identity conflict');return replay;}
  const latest=new Map();for(const row of previous)if(!latest.has(row.stage))latest.set(row.stage,row);
  const missing=stages.slice(0,stages.indexOf(stage)).filter(name=>latest.get(name)?.status!=='approved');
  if(missing.length)throw Error('Missing approved prerequisites: '+missing.join(', '));
  const prior=latest.get(stage);
  if(stage==='requirements'&&prior&&!prior.error?.reset){
   if(prior.progress?.clarification&&prior.status!=='approved')throw Error('Finish the current Requirements clarification first');
   if(prior.status==='approved'){
    const c=await candidate(db,projectId,prior.id);
    if(unresolved(c.artifacts.find(a=>a.logical_id==='requirements')?.content).length)throw Error('Clarify the approved requirements first');
   }
  }
  if(resumeAttempt){
   if(prior?.error?.reset)throw Error('This stage was reset. Start a new attempt instead of resuming its old results.');
   if(prior?.id!==resumeAttempt||['approved','awaiting_approval'].includes(prior.status))throw Error('Resume requires the latest interrupted stage');
   if(prior.input_hash===digest){
    const history=[...(prior.progress?.operations||[]),prior.operation_id];
    return (await db.query("UPDATE pm_planning.bootstrap_attempts SET operation_id=$2,progress=progress||jsonb_build_object('operations',$3::jsonb) WHERE id=$1 RETURNING *",[prior.id,operationId,JSON.stringify(history)])).rows[0];
   }
   if(['pending','running'].includes(prior.status))throw Error('Reconcile the interrupted owner before changing stage inputs');
   await db.query("UPDATE pm_planning.bootstrap_attempts SET status='failed',error=coalesce(error,'{}')||jsonb_build_object('supersededInputs',true) WHERE id=$1",[prior.id]);
   prior.status='failed';
  }
  if(prior&&['pending','running','blocked','awaiting_approval'].includes(prior.status))throw Error('Resume the current stage attempt');
  return (await db.query(`INSERT INTO pm_planning.bootstrap_attempts(id,run_id,stage,attempt,operation_id,input_hash)
   VALUES($1,$2,$3,$4,$5,$6) RETURNING *`,[randomUUID(),runId,stage,(prior?.attempt||0)+1,operationId,digest])).rows[0];
 });}finally{db.release();}
}
async function artifact(pool,projectId,attemptId,logicalId,content,dependencies=[],beforeSave){
 if(!uuid.test(attemptId)||!uuid.test(projectId)||typeof logicalId!=='string'||!/^[a-z][a-z0-9_.-]{0,119}$/.test(logicalId)||
  !Array.isArray(dependencies)||dependencies.some(id=>!uuid.test(id))||new Set(dependencies).size!==dependencies.length)throw Error('Invalid artifact identity');
 const db=await pool.connect();
 try{return await transaction(db,()=>saveArtifact(db,projectId,attemptId,logicalId,content,dependencies,beforeSave));}finally{db.release();}
}
async function saveArtifact(db,projectId,attemptId,logicalId,content,dependencies,beforeSave){
  const digest=hash(content);
  const fence=beforeSave||require('./ownership-context.cjs').getStore()?.beforeSave;
  if(fence)await fence(db);
  const owner=(await db.query(`SELECT a.* FROM pm_planning.bootstrap_attempts a JOIN pm_planning.bootstrap_runs r ON r.id=a.run_id
   WHERE a.id=$1 AND r.project_id=$2 FOR UPDATE OF a`,[attemptId,projectId])).rows[0];
  if(!owner)throw Error('Unknown project stage attempt');
  if(!['pending','running','blocked'].includes(owner.status))throw Error('Stage candidate is frozen');
  for(const id of dependencies){
   const dependency=(await db.query(`SELECT b.id FROM pm_planning.bootstrap_artifacts b
    JOIN pm_planning.bootstrap_attempts a ON a.id=b.attempt_id JOIN pm_planning.bootstrap_runs r ON r.id=a.run_id
    WHERE b.id=$1 AND r.project_id=$2 AND (a.status='approved' OR a.id=$3)`,[id,projectId,attemptId])).rows[0];
   if(!dependency)throw Error('Artifact dependency must be approved and project-scoped');
  }
  const prior=(await db.query('SELECT * FROM pm_planning.bootstrap_artifacts WHERE attempt_id=$1 AND logical_id=$2 ORDER BY version DESC LIMIT 1',[attemptId,logicalId])).rows[0];
  if(prior?.content_hash===digest){
   const refs=(await db.query('SELECT depends_on FROM pm_planning.bootstrap_dependencies WHERE artifact_id=$1 ORDER BY depends_on',[prior.id])).rows.map(r=>r.depends_on);
   if(hash(refs)===hash([...dependencies].sort()))return prior;
  }
  const saved=(await db.query(`INSERT INTO pm_planning.bootstrap_artifacts(id,attempt_id,logical_id,version,content_hash,content)
   VALUES($1,$2,$3,$4,$5,$6) RETURNING *`,[randomUUID(),attemptId,logicalId,(prior?.version||0)+1,digest,JSON.stringify(content)])).rows[0];
  for(const id of dependencies)await db.query('INSERT INTO pm_planning.bootstrap_dependencies VALUES($1,$2)',[saved.id,id]);
  return saved;
}
async function candidate(db,projectId,attemptId){
 const row=(await db.query(`SELECT a.* FROM pm_planning.bootstrap_attempts a JOIN pm_planning.bootstrap_runs r ON r.id=a.run_id
  WHERE a.id=$1 AND r.project_id=$2`,[attemptId,projectId])).rows[0];
 if(!row)throw Error('Unknown Bootstrap attempt');
 const artifacts=(await db.query(`SELECT DISTINCT ON (logical_id) * FROM pm_planning.bootstrap_artifacts
  WHERE attempt_id=$1 ORDER BY logical_id,version DESC`,[attemptId])).rows;
 return {...row,artifacts,revision:hash(artifacts.map(a=>({id:a.id,hash:a.content_hash})).sort((a,b)=>a.id.localeCompare(b.id)))};
}
async function approved(db,projectId,logicalId,{allowStale=false}={}){
 const row=(await db.query(`SELECT b.* FROM pm_planning.bootstrap_artifacts b JOIN pm_planning.bootstrap_attempts a ON a.id=b.attempt_id
  JOIN pm_planning.bootstrap_runs r ON r.id=a.run_id JOIN pm_workspace.features p ON p.id=r.project_id WHERE r.project_id=$1 AND r.id::text=p.content->'bootstrap'->>'runId' AND b.logical_id=$2 AND a.status='approved'
  ORDER BY a.created_at DESC,b.version DESC LIMIT 1`,[projectId,logicalId])).rows[0]||null;
 if(row&&!allowStale)await fresh(db,projectId,row.attempt_id);
 return row;
}
async function fresh(db,projectId,attemptId){
 await require('./patterns.cjs').fresh(db,projectId,attemptId);
 const {rows:context}=await db.query(`SELECT DISTINCT ON (logical_id) logical_id,content FROM pm_planning.bootstrap_artifacts
  WHERE attempt_id=$1 AND logical_id IN ('shared-foundation-prerequisite','planning-context') ORDER BY logical_id,version DESC`,[attemptId]);
 const shared=context.find(a=>a.logical_id==='shared-foundation-prerequisite');
 if(shared)await require('../shared-foundation.cjs').assertSelection(db,projectId,shared.content);
 const retained=context.find(a=>a.logical_id==='planning-context')?.content.retained||[];
 if(retained.length){
  const sources=await require('../source-context.cjs').available(db,projectId);
  if(retained.some(hit=>!sources.some(source=>source.id===hit.sourceId&&source.hash===hit.hash&&source.revision===hit.revision)))
   throw Error('STALE: retained planning sources changed or became unavailable. Regenerate the affected Bootstrap stage.');
 }
 const ux=context.find(a=>a.logical_id==='planning-context')?.content.ux;
 if(ux){
  const {rows:[feature]}=await db.query('SELECT content FROM pm_workspace.features WHERE id=$1',[projectId]);
  if(hash(require('./planning-ux.cjs').current(feature)??null)!==hash(ux))
   throw Error('STALE: approved UX package changed. Regenerate with its current published revision.');
 }
 const dependencies=(await db.query(`SELECT DISTINCT d.depends_on,b.logical_id FROM pm_planning.bootstrap_dependencies d
 JOIN pm_planning.bootstrap_artifacts b ON b.id=d.depends_on
 JOIN pm_planning.bootstrap_artifacts owner ON owner.id=d.artifact_id
 WHERE owner.attempt_id=$1 AND b.attempt_id<>$1`,[attemptId])).rows;
 for(const d of dependencies){const current=await approved(db,projectId,d.logical_id);if(current?.id!==d.depends_on)throw Error('STALE: approved '+d.logical_id+' changed');}
}
async function decide(pool,projectId,attemptId,revision,decision,actor,reason='',feedbackScope='stage',patternOverride=null,automatic=false){
 if(!['approve','reject'].includes(decision)||!actor)throw Error('Signed-in reviewer and decision required');
 if(!['stage','documentation'].includes(feedbackScope))throw Error('Invalid feedback scope');
 const db=await pool.connect();
 try{return await transaction(db,async()=>{
  const p=(await db.query('SELECT * FROM pm_workspace.features WHERE id=$1 FOR UPDATE',[projectId])).rows[0];
  await require('./ownership-context.cjs').getStore()?.beforeSave?.(db);
  const c=await candidate(db,projectId,attemptId);
  const previous=p?.content.approvals?.[c.approval_reference?.key];
  if(previous?.actor===actor&&previous.revision===revision&&previous.status===(decision==='approve'?'approved':'rejected')&&((decision==='approve'&&c.status==='approved')||(decision==='reject'&&c.status==='failed')))return previous;
  if(c.status!=='awaiting_approval'||c.revision!==revision)throw Error('Reload the current Bootstrap candidate');
  if(c.stage==='requirements'){
   const content=c.artifacts.find(a=>a.logical_id==='requirements')?.content;
   if(!content||unresolved(content).length)throw Error('Clarify all mandatory architecture constraints first');
   if(c.progress.clarification||content.clarifications){
    if(automatic)throw Error('Human approval required for clarified requirements');
    if(decision==='approve'&&needsAnswerReview(c))throw Error('Review the saved answers before approving this revision');
    if(decision==='approve'&&!c.progress.publication?.requirements)throw Error('Publish the clarified requirements first');
    if(p.content.bootstrap?.runId!==c.run_id)throw Error('Reload the current Foundation run');
    const latest=await currentRequirements(db,c.run_id);
    if(latest.id!==c.id)throw Error('Reload the current Requirements revision');
    require('./patterns.cjs').validateConstraints(content.architectureConstraints,content,require('./patterns.cjs').load().catalog);
   }
  }
  if(decision==='approve')await fresh(db,projectId,attemptId);
  if(patternOverride){
   await fresh(db,projectId,attemptId);
   if(c.stage!=='architecture'||decision!=='reject'||feedbackScope!=='stage'||!String(reason||'').trim())throw Error('Architecture profile override requires a reason and a full revision');
   const recommendation=c.artifacts.find(a=>a.logical_id==='architecture-pattern-recommendation');
   if(!recommendation||!recommendation.content.ranked.some(r=>r.profileId===patternOverride.profileId))throw Error('Unknown alternative architecture profile');
   patternOverride={profileId:patternOverride.profileId,recommendationHash:hash(recommendation.content),reason:String(reason).trim().slice(0,2000),actor};
  }
  if(decision==='approve')require('./patterns.cjs').validatePackage(c,c.artifacts.some(a=>a.logical_id==='architecture-pattern-recommendation')?await approved(db,projectId,'requirements'):undefined);
  if(!c.artifacts.length)throw Error('Empty stage cannot be approved');
  if(decision==='approve'&&['requirements','architecture','development_plan'].includes(c.stage)&&(!Object.keys(c.progress?.publication||{}).length||c.progress.publicationRevision!==c.revision))throw Error('Publish this exact stage revision for review before approval');
  let foundationCoverage;
  if(decision==='approve'&&c.stage==='architecture'&&p.content.foundationExecution){
   const manifest=c.artifacts.find(a=>a.logical_id==='stack-manifest'),s=p.content.foundationExecution;
   foundationCoverage=s.coverageCandidates?.[manifest?.id];
   if(!foundationCoverage||foundationCoverage.policy.owner!==actor||foundationCoverage.policy.baselineHash!==hash(manifest.content)||foundationCoverage.review.actor!==foundationCoverage.policy.reviewer)throw Error('The architecture owner and named technical reviewer must confirm exact Foundation coverage and mutation fixtures before architecture approval');
   require('../foundation-execution.cjs').coverage(foundationCoverage.policy);
   const held=await require('../foundation-controller.cjs').hold(p,require('../foundation-controller.cjs').runner);s.runnerEpoch=held.epoch;s.authorityHeld=true;
  }
  if(decision==='approve'&&c.stage==='epic_planning'){
   const plan=c.artifacts.find(a=>a.logical_id==='epic-plan');
   if(!plan)throw Error('Epic planning candidate missing');
   await require('../planning-v2/engine.cjs').approve(db,plan.content.proposalId,plan.content.revision,actor,false);
   Object.assign(p,(await db.query('SELECT * FROM pm_workspace.features WHERE id=$1',[projectId])).rows[0]);
  }
  // Reuse project approvals and their existing event audit; stage storage holds only a reference.
  p.content.approvals??={};const key='bootstrap:'+attemptId+':'+revision+':'+decision+':'+randomUUID();
  const record={id:key,gate:'bootstrap:'+c.stage,status:decision==='approve'?'approved':'rejected',actor,rationale:String(reason).slice(0,2000),feedbackScope,revision,artifacts:c.artifacts.map(a=>a.id),at:new Date().toISOString(),...(patternOverride?{patternOverride}:{}),...(c.stage==='architecture'&&c.artifacts.some(a=>a.logical_id==='architecture-pattern-recommendation')?{architecturePattern:c.artifacts.find(a=>a.logical_id==='architecture-pattern-recommendation').content}: {})};
  p.content.approvals[key]=record;
  if(decision==='approve'){
   p.content.bootstrap??={};p.content.bootstrap.runId=c.run_id;
   const manifest=c.artifacts.find(a=>a.logical_id==='stack-manifest');
   if(manifest){
    if(manifest.content.patternBinding)require('./contracts.cjs').validateManifest(manifest.content,projectId);
    const before=await approved(db,projectId,'stack-manifest',{allowStale:true});
    if(before?.content.patternBinding&&(!manifest.content.patternBinding||manifest.content.patternBinding.supersedesDecisionId!==before.content.patternBinding.decisionId))throw Error('Conflicting architecture requires an explicit superseding approved ADR');
    if(c.progress.reconFollowupId)await require('./reconciliation.cjs').resolve(db,projectId,c.progress.reconFollowupId,manifest,actor,reason);
    await require('./reconciliation.cjs').revision(db,p,before,manifest,actor);
    p.content.bootstrap.manifest={id:manifest.id,hash:manifest.content_hash,version:manifest.content.manifestVersion};
    if(foundationCoverage){
     const execution=require('../foundation-execution.cjs'),s=p.content.foundationExecution;
     execution.supersede(p);s.coverage=foundationCoverage.policy;s.coverageReview=foundationCoverage.review;s.expectedRuntimeMs=foundationCoverage.expectedRuntimeMs;
     if(before&&require('./readiness.cjs').foundationHash(before.content)!==require('./readiness.cjs').foundationHash(manifest.content))execution.revoke(p,{repositoryId:s.repositoryId,reason:'Approved materially incompatible Foundation architecture',requirements:manifest.content.foundationRequirements.filter(r=>r.mandatory).map(r=>r.id)});
     else {s.epoch++;s.assurance=null;s.state=s.validations.length?'Revalidating':'Pending';for(const waiver of s.waivers)waiver.invalidatedAt=Date.now();}
    }
   }
   p.content.bootstrap.approvedArtifacts??={};
   for(const artifact of c.artifacts)p.content.bootstrap.approvedArtifacts[artifact.logical_id]={id:artifact.id,hash:artifact.content_hash,content:artifact.content};
   const docs=c.artifacts.find(a=>a.logical_id==='foundation-documentation');
   p.content.bootstrap.approvedSources??={};
   for(const [title,source] of Object.entries(p.content.bootstrap.approvedSources))if(stages.indexOf(source.bootstrapStage)>=stages.indexOf(c.stage))delete p.content.bootstrap.approvedSources[title];
   const pages=docs?.content.pages||Object.fromEntries(c.artifacts.filter(a=>['requirements','development-plan'].includes(a.logical_id)).map(a=>[a.logical_id,JSON.stringify(a.content,null,2)]));
   for(const [title,text] of Object.entries(pages)){
    const receipt=c.progress.publication?.[title];
    if(receipt)p.content.bootstrap.approvedSources[title]={id:receipt.id,title,text,url:receipt.url,updatedAt:record.at,type:'spec',approvalStatus:'approved',bootstrapStage:c.stage};
   }
  }
  await require('../journey.cjs').save(db,p,actor,'Reviewed Bootstrap stage',record);
  await db.query('UPDATE pm_planning.bootstrap_attempts SET status=$2,approval_reference=$3,feedback=$4 WHERE id=$1',
   [attemptId,decision==='approve'?'approved':'failed',{project:projectId,key,revision},{decision,reason,scope:feedbackScope,...(patternOverride?{patternOverride}: {})}]);
  if(decision==='approve'&&c.stage==='epic_planning')await db.query("UPDATE pm_planning.bootstrap_runs SET lifecycle='foundation' WHERE id=$1",[c.run_id]);
  return record;
 });}finally{db.release();}
}
function unresolved(content){
 return (content?.architectureConstraints||[]).filter(rule=>!rule.known||rule.kind==='review_required');
}
async function currentRequirements(db,runId,lock=true){
 return (await db.query("SELECT * FROM pm_planning.bootstrap_attempts WHERE run_id=$1 AND stage='requirements' ORDER BY attempt DESC LIMIT 1"+(lock?' FOR UPDATE':''),[runId])).rows[0];
}
function clarificationQuestions(content){
 return unresolved(content).map((rule,index)=>({
  id:rule.id,label:'Q-'+String(index+1).padStart(3,'0'),
  ...require('./requirements.cjs').nextQuestion(content,rule)
 }));
}
function needsAnswerReview(c){
 if(c.stage!=='requirements'||c.status!=='awaiting_approval'||!c.progress?.clarification)return false;
 const content=c.artifacts.find(a=>a.logical_id==='requirements')?.content;
 return !unresolved(content).length&&content.clarifications.some(a=>{
  const rule=content.architectureConstraints.find(r=>r.id===a.id);
  return !a.followUp&&(!c.progress.clarification.assessedScope&&require('./requirements.cjs').pendingDecision(a.response)||
   rule?.kind.endsWith('_deployment')&&!c.progress.clarification.checkedEvidence);
 });
}
async function clarificationSource(db,projectId,{attemptId,revision,replaces},request,lock=false){
 const project=(await db.query('SELECT * FROM pm_workspace.features WHERE id=$1'+(lock?' FOR UPDATE':''),[projectId])).rows[0];
 const source=await candidate(db,projectId,attemptId);
 if(source.stage!=='requirements'||source.run_id!==project?.content.bootstrap?.runId||source.revision!==revision||source.error?.reset)throw Error('Reload the current Requirements revision');
 if(lock&&!(await db.query('SELECT pg_try_advisory_xact_lock(hashtext($1)) AS ok',['bootstrap-run:'+source.run_id])).rows[0].ok)throw Error('Foundation is busy');
 const latest=await currentRequirements(db,source.run_id,lock);
 if(request&&latest.progress.clarification?.request===request&&!latest.error?.reset&&latest.feedback?.decision!=='reject')return {replay:await candidate(db,projectId,latest.id)};
 let editing=false;
 if(replaces){
  if(latest.id!==replaces.id||latest.status!=='awaiting_approval'||latest.progress.clarification?.source!==attemptId||
    latest.progress.clarification.revision!==revision||latest.error?.reset)throw Error('Reload the current Requirements revision');
  const current=await candidate(db,projectId,latest.id);
  if(current.revision!==replaces.revision)throw Error('Reload the current Requirements revision');
  editing=true;
 }
 const correction=latest.progress.clarification?.source===attemptId&&latest.feedback?.decision==='reject'&&!latest.error?.reset;
 if(!editing&&!correction&&(latest.id!==attemptId||!['approved','awaiting_approval'].includes(latest.status)))throw Error('Reload the current Requirements revision');
 await fresh(db,projectId,source.id);
 const original=source.artifacts.find(a=>a.logical_id==='requirements');
 return {project,source,latest,original,feedback:correction?latest.feedback.reason:undefined};
}
async function clarify(pool,projectId,{attemptId,revision,answers,replaces},actor,ask){
 if(!actor)throw Error('Signed-in contributor required');
 const identity={attemptId,revision,replaces},request=hash({...identity,answers,actor});
 const before=await clarificationSource(pool,projectId,identity,request);
 if(before.replay)return before.replay;
 // Never hold a database lock during inference. Recheck the exact head before saving.
 const revised=await require('./requirements.cjs').interpretAnswers(before,answers,ask);
 return require('../planning-modes.cjs').projectTransaction(pool,async db=>{
  const {project:p,source,latest,original,replay}=await clarificationSource(db,projectId,identity,request,true);
  if(replay)return replay;
  if(latest.id!==before.latest.id)throw Error('Reload the current Requirements revision');
  if((await db.query("SELECT id FROM pm_workspace.lifecycle_operations WHERE project=$1 AND kind='project-bootstrap' AND state IN ('queued','running')",[projectId])).rowCount)throw Error('Foundation is busy');
  const id=randomUUID(),clarification={source:attemptId,revision,request,actor,checkedEvidence:true,assessedScope:true,followUp:unresolved(revised).length>0,at:new Date().toISOString()};
  if(latest.status==='awaiting_approval')await db.query("UPDATE pm_planning.bootstrap_attempts SET status='failed',error=$2 WHERE id=$1",[latest.id,{supersededBy:id,message:'Revised after clarification'}]);
  await db.query("INSERT INTO pm_planning.bootstrap_attempts(id,run_id,stage,attempt,input_hash,progress) VALUES($1,$2,'requirements',$3,$4,$5)",[id,source.run_id,latest.attempt+1,request,{clarification}]);
  for(const item of source.artifacts.filter(a=>['requirements','planning-context','shared-foundation-prerequisite'].includes(a.logical_id))){
   const refs=(await db.query('SELECT depends_on FROM pm_planning.bootstrap_dependencies WHERE artifact_id=$1',[item.id])).rows.map(r=>r.depends_on);
   await saveArtifact(db,projectId,id,item.logical_id,item===original?revised:item.content,refs);
  }
  await db.query("UPDATE pm_planning.bootstrap_attempts SET status='awaiting_approval' WHERE id=$1",[id]);
  await require('../journey.cjs').save(db,p,actor,'Prepared clarified requirements for review',{...clarification,attemptId:id});
  return candidate(db,projectId,id);
 });
}
module.exports={needsAnswerReview,clarify,unresolved,clarificationQuestions,clarificationSource,stages,intake,start,inspect,attempt,artifact,candidate,approved,fresh,decide};
