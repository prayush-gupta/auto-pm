const {ingest}=require('./live-desk.cjs'),commands=require('./live-desk-commands.cjs');
async function sync(pool,projectId){
 const installed=(await pool.query("SELECT to_regclass('pm_planning.blocker_questions') AS questions")).rows[0].questions;
 if(!installed)return;
 await require('./live-desk-reviews.cjs').sync(pool,projectId);
 await require('./live-desk-retries.cjs').sync(pool,projectId);
 const questions=(await pool.query("SELECT id,question,reason,scope,state,revision FROM pm_planning.blocker_questions WHERE project_id=$1 AND scope->>'system'='bootstrap' AND state IN ('open','partial') ORDER BY created_at LIMIT 100",[projectId])).rows;
 for(const q of questions){
  const id='bootstrap-question:'+q.id+':'+q.revision;
  await ingest(pool,{event_uid:id,project_id:projectId,activity_id:'question:'+q.id,source:'bootstrap',type:'clarification.requested',payload:{action_id:id,question:q.question,context:q.reason,summary:'Owner input is required. Independent work may continue.'}});
  await pool.query("UPDATE pm_live.actions SET status='superseded' WHERE project_id=$1 AND activity_id=$2 AND id<>$3 AND status IN ('open','submitted')",[projectId,'question:'+q.id,id]);
  const current=(await pool.query('SELECT status FROM pm_live.actions WHERE project_id=$1 AND id=$2',[projectId,id])).rows[0];
  if(current?.status==='open')await commands.context(pool,projectId,id,{handler:'native',checkpoint:{kind:'bootstrap_answer',question_id:q.id,revision:q.revision}});
 }
 await pool.query(`UPDATE pm_live.actions a SET status='resolved',updated_at=now() WHERE a.project_id=$1 AND a.id LIKE 'bootstrap-question:%' AND a.status IN ('open','submitted') AND EXISTS(SELECT 1 FROM pm_planning.blocker_questions q WHERE q.project_id=a.project_id AND 'question:'||q.id::text=a.activity_id AND q.state IN ('confirmed','published','dismissed','superseded'))`,[projectId]);
}
async function dispatch(pool,projectId,service,submit){
 const row=await commands.claim(pool,projectId,'native');if(!row)return null;
 try{
  if(row.checkpoint.kind==='bootstrap_retry'){await require('./live-desk-retries.cjs').apply(pool,row,submit);return row.id;}
  if(row.checkpoint.kind==='bootstrap_review'){const summary=await require('./live-desk-reviews.cjs').apply(pool,row,submit);await commands.outcome(pool,projectId,row.id,{success:true,confirmed:true,summary});await ingest(pool,{event_uid:'review-applied:'+row.id,project_id:projectId,activity_id:'bootstrap-review:'+row.checkpoint.attempt_id,source:'bootstrap',type:'approval.resolved',payload:{summary}});return row.id;}
  if(row.checkpoint.kind!=='bootstrap_answer'||!row.actor)throw Error('Unsupported continuation');
  const q=(await pool.query('SELECT scope,state,revision FROM pm_planning.blocker_questions WHERE project_id=$1 AND id=$2',[projectId,row.checkpoint.question_id])).rows[0];
  if(!q||q.scope.system!=='bootstrap')throw Error('Question no longer available');
  const prior=(await pool.query("SELECT * FROM pm_planning.blocker_answers WHERE question_id=$1 AND actor=$2 AND content->>'response'=$3 AND state IN ('proposed','approved') ORDER BY version DESC LIMIT 1",[row.checkpoint.question_id,row.actor,row.payload.response])).rows[0];
  if(!(['open','partial'].includes(q.state)&&q.revision===row.checkpoint.revision)&&!(prior&&['confirmed','published'].includes(q.state)&&q.revision===row.checkpoint.revision+1))throw Error('Question changed; review the current question');
  const answer=prior||await service.manual(projectId,{question_id:row.checkpoint.question_id,content:{response:row.payload.response,evidence:[],assumptions:[],uncertainties:[]},complete:true},row.actor);
  if(answer.state!=='approved')await service.decide(projectId,{action:'approve',reason:'Owner-confirmed Bootstrap answer from Live Execution Desk',answers:[{id:answer.id,version:answer.version,scope:q.scope,reviewed:true}]},row.actor);
  await service.publish(projectId,answer.id);
  const run=(await require('./bootstrap/state.cjs').inspect(pool,projectId)).find(r=>r.lifecycle!=='active');
  if(run&&submit)await require('./bootstrap/automation.cjs').advance(pool,projectId,row.actor,run.id,submit,{retry:true});
  await commands.outcome(pool,projectId,row.id,{success:true,confirmed:true,summary:'The owner answer was approved and published through the existing project workflow. Continuation was requested where supported.'});
  await ingest(pool,{event_uid:'answer-applied:'+row.id,project_id:projectId,activity_id:'question:'+row.checkpoint.question_id,source:'bootstrap',type:'clarification.answered',payload:{summary:'The owner answer was confirmed and published.'}});
 }catch(error){
  console.error('Live decision application failed',error.code||error.name);
  await commands.outcome(pool,projectId,row.id,{success:false,confirmed:true,summary:functionalFailure(error)});
 }
 return row.id;
}
function functionalFailure(error){const message=error.message||'';if(/coverage|architecture owner|named technical reviewer/i.test(message))return 'Required architecture reviews are incomplete. Ask the assigned owner and reviewer to confirm coverage in Project Foundation.';if(/revision|reload|changed|supersed|newer/i.test(message))return 'This decision refers to an older version. Open the current review and submit a new decision.';if(/publish|publication|Outline/i.test(message))return 'This response could not be fully published. Check the current version in Project Foundation before retrying application.';if(/dispatch|lifecycle|workflow|n8n/i.test(message))return 'The response was saved but continuation could not be scheduled. Check workflow availability before retrying.';return 'The decision could not be fully applied. Review its current version and required checks in Project Foundation before retrying.';}
module.exports={sync,dispatch,functionalFailure};
