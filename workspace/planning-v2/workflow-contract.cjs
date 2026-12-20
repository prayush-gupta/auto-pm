'use strict';
const {hash}=require('../planning-modes.cjs');
const transitions={
 queued:['running','paused','stopped'],running:['waiting_for_review','waiting_for_answers','failed_retryable','invalid_content','stale','paused','stopped','reconciling','blocked','completed'],
 waiting_for_review:['changes_requested','completed','stale','stopped'],changes_requested:['queued','blocked','stale'],
 waiting_for_answers:['queued','stale','stopped'],failed_retryable:['queued','stopped'],invalid_content:['queued','blocked','stopped'],
 stale:['queued','stopped'],paused:['queued','stopped'],stopped:['queued'],reconciling:['queued','blocked','completed'],blocked:['queued','stopped'],completed:['stale']
};
function transition(from,to,actor){if(!actor||!transitions[from]?.includes(to))throw Object.assign(Error(`Invalid workflow transition ${from} → ${to}`),{code:'INVALID_TRANSITION'});return to;}
function lost(){return Object.assign(Error('Execution ownership changed; this worker cannot save results'),{code:'EXECUTION_SUPERSEDED'});}
function requireWrite(result){if(result.rowCount!==1)throw lost();return result.rows?.[0];}
function fingerprint(value){return hash(value);}
// Display metadata is deliberately outside the approved document, never a
// normalisation of prose, markdown, code, lists or acceptance criteria.
const displayFields=new Set(['panelCollapsed','displayLabel','lastViewedAt']);
function carryForward(before,after,metadata={}){return hash(before)===hash(after)&&Object.keys(metadata).every(k=>displayFields.has(k));}
function errorDetail(error,operationId){
 const code=error.code||'PLANNING_FAILED',recovery=require('./inference-disposition.cjs').requiresRecovery(error);
 const stale=code==='STALE_INPUTS'||/^STALE:/.test(error.message||''),authorization=['IAM_DENIED','scope_denied'].includes(code)||[401,403].includes(error.status);
 const exhausted=code==='CORRECTION_ATTEMPTS_EXHAUSTED',uncertain=code==='PUBLICATION_RECONCILIATION_REQUIRED';
 return {category:code==='EXECUTION_SUPERSEDED'?'ownership':authorization?'authorization':stale?'stale':uncertain?'external_outcome':recovery?'infrastructure':'content',code,error:error.message,operationId,
  retryable:!recovery&&!stale&&!authorization&&!exhausted&&!uncertain,
  recoveryAction:authorization?'restore_access':stale?'review_upstream':exhausted?'review_feedback':recovery||uncertain?'reconcile':'review_and_continue'};
}
function projectStatus({control,operation,attempt}){
 if(['paused','aborted'].includes(control?.state))return {state:control.state==='aborted'?'stopped':'paused',action:'resume'};
 if(['queued','running'].includes(operation?.state))return {state:operation.state,operationId:operation.id,action:null};
 if(attempt?.status==='approved')return {state:'completed',action:'continue'};
 if(attempt?.status==='awaiting_approval')return {state:'waiting_for_review',action:'review'};
 if(attempt?.state==='blocked')return {state:'blocked',action:'review_and_continue'};
 if(attempt?.status==='blocked')return {state:'waiting_for_answers',action:'answer'};
 if(attempt?.feedback?.decision==='reject'&&!attempt.error&&!attempt.progress?.code&&attempt.progress?.feedbackApplied!==hash(attempt.feedback))return {state:'changes_requested',action:'continue'};
 if(attempt?.status==='failed'){
  const error=attempt.progress?.code?attempt.progress:attempt.error||operation?.result||{};
  if(error.category==='stale')return {state:'stale',action:'review_upstream'};
  if(error.recoveryAction==='reconcile')return {state:'reconciling',action:'reconcile'};
  if(error.code==='CORRECTION_ATTEMPTS_EXHAUSTED')return {state:'blocked',action:'review_feedback'};
  return {state:error.category==='content'?'invalid_content':'failed_retryable',action:error.recoveryAction||'continue'};
 }
 return {state:attempt?.status||'queued',action:attempt?.status==='failed'?'continue':null};
}
module.exports={transitions,transition,requireWrite,lost,fingerprint,carryForward,errorDetail,projectStatus};
