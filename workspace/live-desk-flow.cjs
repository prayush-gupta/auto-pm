// Live Execution owns scheduling controls; existing workflows still own all stage transitions.
async function setState(pool,project,state,actor){
 if(!['running','paused','aborted'].includes(state))throw Error('Invalid execution state');
 await require('./planning-modes.cjs').projectTransaction(pool,async db=>{
  await db.query('SELECT id FROM pm_workspace.features WHERE id=$1 FOR UPDATE',[project]);
  const previous=(await db.query('SELECT state FROM pm_workspace.execution_controls WHERE project=$1 FOR UPDATE',[project])).rows[0]?.state;
  if(state==='aborted'||previous==='aborted'&&state==='running'){
   if((await db.query("SELECT to_regclass('pm_proposal.runs') AS installed")).rows[0]?.installed)
    await db.query("UPDATE pm_proposal.runs SET state='queued',owner_token=NULL,generation=generation+1,lease_until=NULL WHERE project=$1 AND state='running'",[project]);
   await db.query(`UPDATE pm_workspace.lifecycle_operations SET state='queued',owner_token=NULL,generation=generation+1,lease_until=NULL,
    execution_id=NULL,step_execution_id=NULL,step_position=0 WHERE project=$1 AND state='running'`,[project]);
  }
  await db.query(`WITH changed AS (INSERT INTO pm_workspace.execution_controls(project,state,actor) VALUES($1,$2,$3) ON CONFLICT(project) DO UPDATE SET state=$2,actor=$3,updated_at=clock_timestamp() RETURNING project,state) INSERT INTO pm_workspace.events(project,actor,action,detail) SELECT project,$3,'Changed execution scheduling',jsonb_build_object('state',state) FROM changed`,[project,state,actor]);
 });
}
async function view(pool,p){
 const control=(await pool.query('SELECT state,updated_at FROM pm_workspace.execution_controls WHERE project=$1',[p.id])).rows[0]||{state:'running'};
 const operations=(await pool.query("SELECT id,kind,state FROM pm_workspace.lifecycle_operations WHERE project=$1 AND state IN ('queued','running') ORDER BY dispatch_after",[p.id])).rows;
 const stages=[],actions=[],docs=p.content.documentation;const held=control.state!=='running';
 const add=(id,label,path,body={},options={})=>actions.push({id,label,path,body,requiresVersion:true,resume:['draft','publish','backlog','foundation'].includes(id),...options});
 if(docs){
  const keys=[...new Set([...(docs.manifest||[]),...Object.keys(docs.artifacts||{}),...Object.keys(docs.exports||{})])];
  for(const [index,prefix,label] of [[0,'thesis/','Product thesis'],[1,'functional/','Functional design'],[2,'technical/','Technical design'],[3,'pm/','Project management']]){
   const items=keys.filter(k=>k.startsWith(prefix)),drafted=items.filter(k=>docs.artifacts?.[k]?.length).length,published=items.filter(k=>docs.exports?.[k]).length;
   const state=docs.stage===index?docs.status:docs.stage>index?'completed':'not_started';
   stages.push({id:prefix.slice(0,-1),label,state,detail:published+' published · '+drafted+' drafted · '+Math.max(0,items.length-drafted)+' pending'});
  }
  if(p.state==='documentation'&&['generating','in_review'].includes(docs.status)&&require('./documentation.cjs').nextArtifact(docs))add('draft','Continue documentation','generate');
  if(docs.status==='exporting')add('publish','Resume publishing to Outline','export');
  if(Object.keys(docs.exports||{}).length)add('refresh','Check documentation for updates','refreshdocumentation');
  actions.push({id:'review-documents',label:'Review documentation',href:'#project/'+p.id+'/documentation'});
 }
 if(['creating','planning','publishing'].includes(p.state))add('backlog','Resume '+(p.state==='creating'?'project setup':'backlog publication'),'resume');
 const installed=(await pool.query("SELECT to_regclass('pm_planning.bootstrap_runs') AS runs")).rows[0]?.runs;
 if(installed){
  const run=(await pool.query('SELECT id,lifecycle,intake FROM pm_planning.bootstrap_runs WHERE project_id=$1 ORDER BY created_at DESC LIMIT 1',[p.id])).rows[0];
  if(run){
   const attempts=(await pool.query('SELECT DISTINCT ON (stage) id,stage,status,attempt FROM pm_planning.bootstrap_attempts WHERE run_id=$1 ORDER BY stage,attempt DESC',[run.id])).rows;
   for(const [id,label] of [['discovery','Discovery'],['requirements','Requirements'],['architecture','Architecture'],['development_plan','Development plan'],['epic_planning','Epic planning'],['foundation_exit','Foundation readiness']]){const a=attempts.find(x=>x.stage===id);stages.push({id,label,state:a?.status||'not_started',detail:a?'Attempt '+a.attempt:'Not started'});}
   if(run.lifecycle!=='active'){
    if(run.intake?.automation==='document-driven')add('foundation','Continue saved Foundation run','bootstrap/continue',{runId:run.id},{requiresVersion:false});
    else{const stage=['discovery','requirements','architecture','development_plan','epic_planning','foundation_exit'].find(id=>!['approved','skipped'].includes(attempts.find(a=>a.stage===id)?.status)),attempt=attempts.find(a=>a.stage===stage);
     if(stage&&attempt?.status!=='awaiting_approval')add('foundation','Continue '+stage.replaceAll('_',' '),'bootstrap/stage',{runId:run.id,stage,...(attempt?.id?{resumeAttempt:attempt.id}:{})},{requiresVersion:false});
     else actions.push({id:'foundation-review',label:'Review Foundation stage',href:'#project/'+p.id+'/foundation'});
    }
   }
  }
 }
 if(!stages.length)stages.push({id:'setup',label:'Project setup',state:p.state,detail:'Saved project state'});
 const busy=operations.length>0||require('./project-control.cjs').status(p.id).active>0;
 return {state:control.state,pauseMode:'after-current-operation',busy,documentation:require('./live-desk-documentation.cjs').view(p),queued:operations.filter(o=>o.state==='queued').length,stages,actions:actions.map(action=>({...action,disabled:!action.href&&(held||busy),disabledReason:held?'Resume scheduling first.':busy?'An operation is already running.':null}))};
}
module.exports={setState,view};
