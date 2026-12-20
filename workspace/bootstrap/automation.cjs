'use strict';
const state=require('./state.cjs');
const {stableId}=require('./publication.cjs');
const automatic=run=>run?.intake?.automation==='document-driven';
const publication=()=>require('./publication.cjs');
const automaticApprovalStages=new Set(['requirements','development_plan','epic_planning']);
// Each stage retains its own durable lifecycle operation and existing approval/publication checks.
async function advance(pool,projectId,actor,runId,submit,{retry=false,reviewAttempt,adapters={},currentOperationId=null,developmentPlanning=false}={}){
 const run=(await state.inspect(pool,projectId)).find(r=>r.id===runId);
 if(!automatic(run))return null;
 require('../project-control.cjs').check();
 const latest=stage=>run.attempts.filter(a=>a.stage===stage).sort((a,b)=>b.attempt-a.attempt)[0];
 async function queue(stage,a,extra={}){
  const request={runId,stage,developmentPlanning,...(a&&!a.stale&&!a.error?.reset&&['failed','blocked','pending','running'].includes(a.status)?{resumeAttempt:a.id}:{}),...extra};
  if(reviewAttempt){
   if(!retry||a?.status!=='failed'||request.resumeAttempt!==reviewAttempt)throw Error('The failed step has changed. Reload Foundation.');
   request.reviewAttempt=reviewAttempt;
  }
  // A retry is a new lifecycle owner; normal continuations use deterministic keys.
  const clarified=stage==='architecture'&&latest('requirements')?.progress?.clarification?latest('requirements').id:'';
  const key=stableId(runId+':'+stage+clarified+':'+(a?.id||'initial')+':'+(a?.operation_id||'new')+':'+(a?.status||'new')+':'+String(retry)+':'+(a?.progress?.reset?.id||a?.progress?.reset?.at||run.operations?.find(o=>o.result?.code==='FOUNDATION_RESET')?.id||'')+':'+(extra.deliveryGeneration||''));
  return require('../planning-modes.cjs').projectTransaction(pool,async db=>{
   await db.query('SELECT id FROM pm_workspace.features WHERE id=$1 FOR UPDATE',[projectId]);
   await adapters.beforeSave?.(db);
   const active=(await db.query("SELECT id,state FROM pm_workspace.lifecycle_operations WHERE project=$1 AND kind='project-bootstrap' AND state IN ('queued','running') AND ($2::uuid IS NULL OR id<>$2) ORDER BY dispatch_after LIMIT 1",[projectId,currentOperationId])).rows[0];
   if(active)return {operationId:active.id,state:active.state};
   return submit(projectId,actor,'project-bootstrap',key,request,db);
  });
 }
 for(const stage of state.stages){
  // Foundation continuation stops at the approved architecture boundary.
  // Development Planning is an explicit, separately requested phase.
  if(stage==='development_plan'&&!developmentPlanning){
   const owner=latest('epic_planning');
   // Existing delivered plans may still need a readiness check. Never start
   // another planning operation or validation from this read-only tracker pass.
   if(owner?.status==='approved'&&!owner.stale&&owner.progress?.delivery?.artifactId){
    const plan=await state.approved(pool,projectId,'epic-plan');
    if(plan?.id!==owner.progress.delivery.artifactId)throw Error('Review the current delivery before checking readiness');
    const {rows:[feature]}=await pool.query('SELECT content FROM pm_workspace.features WHERE id=$1',[projectId]);
    const call=adapters.tracker||require('../planning-setup.cjs').tracker({featureId:projectId});
    const pendingWorkPackages=[];
    for(const [id,item] of Object.entries(feature.content.bootstrap?.workPackages||{})){
     if(item.kind!=='foundation'||item.invalidatedAt||item.isEpic)continue;
     const wp=await call('GET','/api/v3/work_packages/'+id);
     const status=await call('GET',wp._links.status.href);
     if(status.isClosed!==true)pendingWorkPackages.push(id);
    }
    const result={status:pendingWorkPackages.length?'foundation_execution':'verification_required',runId,pendingWorkPackages,checkedAt:new Date().toISOString()};
    await require('./ownership-context.cjs').query(pool,"UPDATE pm_planning.bootstrap_attempts SET progress=progress||jsonb_build_object('readiness',$2::jsonb) WHERE id=$1 AND status='approved'",[owner.id,JSON.stringify(result)]);
    return result;
   }
   return {status:'foundation_complete',runId,nextStage:stage};
  }
  let a=latest(stage);
  if(stage==='requirements'&&a&&!a.error?.reset){
   if(['approved','awaiting_approval'].includes(a.status)){
    const c=await state.candidate(pool,projectId,a.id);
    if(state.unresolved(c.artifacts?.find(item=>item.logical_id==='requirements')?.content).length)return {status:'blocked',attemptId:a.id};
   }
   if(a.progress?.clarification&&a.status!=='approved')return {status:a.status,attemptId:a.id};
  }
  if(a?.status==='approved'&&!a.stale){
   if(stage==='architecture'&&!a.progress?.approvedPublicationRevision)await publication().publish(pool,projectId,a.id,adapters.outline);
   continue;
  }
  // Development Planning prepares drafts. Implementation readiness is a separate lifecycle.
  if(stage==='foundation_exit'){
   const epics=await state.approved(pool,projectId,'epic-plan');
   const owner=latest('epic_planning');
   if(owner.progress?.deliveryDrafts?.artifactId!==epics.id){
    if(!currentOperationId)return queue('epic_planning',owner,{deliveryOnly:true,deliveryGeneration:run.operations?.find(o=>o.input?.deliveryOnly)?.id||'initial'});
    try{
     const delivery=await require('./delivery-planning.cjs').publish(pool,projectId,epics,actor,adapters);
     if(delivery.status==='awaiting_decision'){
      await require('./ownership-context.cjs').query(pool,"UPDATE pm_planning.bootstrap_attempts SET progress=progress||jsonb_build_object('deliveryDecision',$2::jsonb),error=NULL WHERE id=$1",[owner.id,JSON.stringify(delivery)]);
      return {...delivery,attemptId:owner.id};
     }
     await require('./ownership-context.cjs').query(pool,"UPDATE pm_planning.bootstrap_attempts SET progress=(progress-'deliveryDecision')||jsonb_build_object('deliveryDrafts',$2::jsonb),error=NULL WHERE id=$1",[owner.id,JSON.stringify({artifactId:epics.id,...delivery})]);
    }catch(error){
     await require('./ownership-context.cjs').query(pool,'UPDATE pm_planning.bootstrap_attempts SET error=$2 WHERE id=$1',[owner.id,{message:error.message.slice(0,2000),phase:'delivery_planning'}]);
     throw error;
    }
   }
   return {status:'drafts_ready',runId};
  }
  if(a?.status==='awaiting_approval'){
   if(stage!=='epic_planning')await publication().publish(pool,projectId,a.id,adapters.outline);
   if(stage==='architecture')return {status:'awaiting_approval',attemptId:a.id};
   if(!automaticApprovalStages.has(stage))return null;
   const c=await state.candidate(pool,projectId,a.id);
   await state.decide(pool,projectId,a.id,c.revision,'approve',actor,'Automatic document-driven Foundation progression; architecture decisions require owner confirmation.','stage',null,true);
    require('../planning-v2/fault-injection.cjs').checkpoint('after-approval');
   continue;
  }
  if(a?.status==='blocked'){
   if(!retry)return {status:'blocked',attemptId:a.id};
   const ids=a.progress?.questions||[];
   if(ids.length){
    const answers=(await require('./ownership-context.cjs').query(pool,"SELECT DISTINCT q.id FROM pm_planning.blocker_questions q JOIN pm_planning.blocker_answers a ON a.question_id=q.id JOIN pm_planning.blocker_publications bp ON bp.answer_id=a.id WHERE q.project_id=$1 AND q.id=ANY($2::uuid[]) AND q.state='published' AND a.state='approved' AND bp.state='published'",[projectId,ids])).rows;
    if(answers.length!==ids.length)return {status:'blocked',attemptId:a.id};
   }
  }
  if(a?.status==='failed'&&!a.error?.reset&&!retry)return {status:'failed',attemptId:a.id};
  return queue(stage,a);
 }
 return {status:'active',runId};
}
async function runInternal(pool,project,actor,id,input,blockers,submit,adapters={}){
 if(input.deliveryOnly){const continuation=await advance(pool,project,actor,input.runId,submit,{adapters,currentOperationId:id,retry:true,developmentPlanning:input.developmentPlanning===true});return {stage:'epic_planning',status:continuation?.status||'complete',continuation};}
 const result=await require('./engine.cjs').execute(pool,project,actor,id,input,blockers,adapters);
 if(result.status==='blocked')return result;
 try{
  const continuation=await advance(pool,project,actor,input.runId,submit,{adapters,currentOperationId:id,developmentPlanning:input.developmentPlanning===true});
  if(result.id)await require('./ownership-context.cjs').query(pool,'UPDATE pm_planning.bootstrap_attempts SET error=NULL WHERE id=$1',[result.id]);
  return {...result,continuation};
 }catch(error){
  if(result.id)await require('./ownership-context.cjs').query(pool,'UPDATE pm_planning.bootstrap_attempts SET error=$2 WHERE id=$1',[result.id,{message:error.message.slice(0,2000),phase:'automatic_progression'}]);
  throw error;
 }
}
function run(pool,project,actor,id,input,blockers,submit,adapters={}){return require('./ownership-context.cjs').run({beforeSave:adapters.beforeSave},()=>runInternal(pool,project,actor,id,input,blockers,submit,adapters));}
module.exports={automatic,advance,run};
