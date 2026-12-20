'use strict';
const crypto=require('node:crypto'),engine=require('./engine.cjs'),designs=require('./design.cjs'),operations=require('./operations.cjs');
const uuid=()=>crypto.randomUUID();
const conflict=()=>operations.conflict('The draft changed. Reload before applying this operation.');
const actor=()=>require('../iam/context.cjs').storage.getStore()?.context?.actorId||'internal';
async function project(db,id){const p=(await db.query('SELECT id,name,state,updated_at,content FROM pm_workspace.features WHERE id=$1',[id])).rows[0];if(!p)throw Object.assign(Error('Project unavailable'),{status:404});return p;}
async function report(db,projectId,id,lock=false){await project(db,projectId);const r=(await db.query(`SELECT * FROM pm_reporting.reports WHERE project_id=$1 AND id=$2${lock?' FOR UPDATE':''}`,[projectId,id])).rows[0];if(!r)throw Object.assign(Error('Report unavailable'),{status:404});return r;}
async function inspect(db,projectId,id){const r=await report(db,projectId,id),value=await engine.call(projectId,'design',{id:r.engine_id});designs.validate(value.design);return {...r,...value};}
async function create(pool,projectId,title,key,{reconcile=false}={}){
 if(typeof title!=='string'||!title.trim()||title.length>160)throw Error('Name the report (1–160 characters)');
 return operations.run(pool,{project:projectId,kind:'create',actor:actor(),key,reconcile,request:{title}},
  async db=>{await project(db,projectId);return {id:uuid()};},
  op=>operations.dispatch(pool,op,'create',{title},engine.call),
  async(db,op,out)=>(await db.query('INSERT INTO pm_reporting.reports(id,project_id,engine_id,title) VALUES($1,$2,$3,$4) RETURNING *',[op.expected.id,projectId,out.result.id,title])).rows[0]);
}
async function list(db,projectId){
 await project(db,projectId);let native;
 try{native=await engine.call(projectId,'list');}catch(error){if(error.status!==503)throw error;native={reports:[]};}
 for(const item of native.reports){
  if(!Number.isSafeInteger(item.id)||item.id<=0||typeof item.title!=='string')throw Error('Invalid native report listing');
  await db.query('INSERT INTO pm_reporting.reports(id,project_id,engine_id,title) VALUES($1,$2,$3,$4) ON CONFLICT(project_id,engine_id) DO UPDATE SET title=excluded.title',[uuid(),projectId,item.id,item.title]);
 }
 return (await db.query('SELECT id,title,engine_id,revision,updated_at FROM pm_reporting.reports WHERE project_id=$1 ORDER BY updated_at DESC',[projectId])).rows;
}
async function sync(pool,projectId,{daily=false,read,engineCall=engine.call,binding,key,trackerId,reconcile=false}={}){
 await pool.query('SELECT pm_reporting.expire_previews($1)',[projectId]);
 if(!key){
  const due=(await pool.query('SELECT next_due,refreshed_at FROM pm_reporting.current_data WHERE project_id=$1',[projectId])).rows[0];
  if(daily&&due&&new Date(due.next_due)>new Date()||!daily&&due?.refreshed_at&&Date.now()-new Date(due.refreshed_at).getTime()<5000)return {state:'current'};
 }
 try{return await operations.run(pool,{project:projectId,kind:'sync',actor:binding?'scheduler':actor(),key,reconcile,request:{daily},validate:async(_op,out)=>{
  if(out.skip)return;
  const state=await engineCall(projectId,'data-state',{},_op.signal);
  if(String(state.generation)!==String(out.nativeGeneration))throw conflict();
 }},
  async db=>{
   const p=binding?null:await project(db,projectId);
   await db.query('INSERT INTO pm_reporting.current_data(project_id) VALUES($1) ON CONFLICT DO NOTHING',[projectId]);
   const before=(await db.query('SELECT * FROM pm_reporting.current_data WHERE project_id=$1 FOR UPDATE',[projectId])).rows[0];
   if(daily&&new Date(before.next_due)>new Date()||!daily&&before.refreshed_at&&Date.now()-new Date(before.refreshed_at).getTime()<5000)return {skip:true};
   return {generation:before.generation,policy:before.policy,tracker:Number(binding?binding.tracker_project:trackerId===undefined?(p.content.openProject?.id||p.content.settings?.openProjectId||0):trackerId),
    effectivePolicy:binding?.policy||(Object.keys(before.policy||{}).length?before.policy:p.content.reportingPolicy||{})};
  },
  async op=>{
   if(op.expected.skip)return {skip:true};
   let value=op.external_request?.payload;
   if(!value){
    const tracker=op.expected.tracker;
    const empty=warning=>({rows:[],mapping:{warnings:[warning],risk:'unavailable'},readAt:new Date().toISOString()});
    if(!tracker&&!binding)value=empty('No OpenProject destination linked');
    else try{
     value=await require('./source.cjs').collect(tracker,op.expected.effectivePolicy,read||require('./source.cjs').reader(op.signal,{featureId:projectId}));
     value.mapping.trackerId=tracker;
    }catch(error){
     if(binding||read||op.signal.aborted)throw error;
     const prior=(await pool.query('SELECT mapping FROM pm_reporting.current_data WHERE project_id=$1',[projectId])).rows[0];
     if(prior?.mapping?.types)throw error;
     value=empty('OpenProject unavailable. Check the project connection and retry.');
    }
    if(!binding){
     value.activity=await require('./activity.cjs').collect(pool,await project(pool,projectId));
     value.mapping.sources={};
     for(const row of value.activity)value.mapping.sources[row.source]=(value.mapping.sources[row.source]||0)+1;
    }
   }
   const result=await operations.dispatch(pool,op,'sync',value,engineCall);return {value:result.payload,nativeGeneration:result.result.generation};
  },
  async(db,op,out)=>{
   if(out.skip)return {state:'current'};
   const before=(await db.query('SELECT generation,policy FROM pm_reporting.current_data WHERE project_id=$1 FOR UPDATE',[projectId])).rows[0];
   if(String(before.generation)!==String(op.expected.generation)||operations.hash(before.policy)!==operations.hash(op.expected.policy))throw conflict();
   const live=binding?(await db.query('SELECT tracker_project,policy FROM pm_reporting.source_bindings WHERE id=$1',[projectId])).rows[0]:await project(db,projectId);
   const tracker=Number(binding?live.tracker_project:trackerId===undefined?(live.content.openProject?.id||live.content.settings?.openProjectId||0):trackerId);
   const policy=binding?live.policy:Object.keys(before.policy||{}).length?before.policy:live.content.reportingPolicy||{};
   if(tracker!==op.expected.tracker||operations.hash(policy)!==operations.hash(op.expected.effectivePolicy))throw conflict();
   const value=out.value;
   const result=(await db.query(`UPDATE pm_reporting.current_data SET rows=$2,mapping=$3,refreshed_at=$4,native_generation=$5,attempted_at=now(),next_due=(date_trunc('day',now() AT TIME ZONE 'Asia/Dubai')+interval '1 day') AT TIME ZONE 'Asia/Dubai',error=NULL,generation=generation+1 WHERE project_id=$1 RETURNING refreshed_at,generation`,[projectId,JSON.stringify(value.rows),JSON.stringify(value.mapping),value.readAt,out.nativeGeneration])).rows[0];
   return {state:'refreshed',...result};
  });}catch(error){
  if(error.code==='REPORTING_OPERATION_CONFLICT'||error.constraint==='reporting_one_project_operation')return {state:'running',operationId:error.operationId};
  await pool.query("UPDATE pm_reporting.current_data SET attempted_at=now(),next_due=now()+interval '15 minutes',error=$2 WHERE project_id=$1",[projectId,'Refresh failed: '+String(error.message).slice(0,300)]);
  return {state:'stale',operationId:error.operationId,error:'Refresh failed; last good data is preserved. Retry the same operation ID.'};
 }
}
async function mutate(pool,projectId,id,body,who,sourceDesign,{reconcile=false}={}){
 const {operationId,...requestBody}=body;
 return operations.run(pool,{project:projectId,report:id,kind:'mutate',actor:who,key:operationId,reconcile,request:{body:requestBody,sourceDesign:typeof sourceDesign==='function'?undefined:sourceDesign},validate:async(op,out)=>{
  const latest=await engine.call(projectId,'design',{id:op.expected.r.engine_id},op.signal);
  if(latest.token!==out.nativeToken)throw conflict();
 }},
  async db=>{
   const r=await report(db,projectId,id,true);if(String(body.revision)!==String(r.revision))throw conflict();
   const checkpoint=body.action==='restore'?(await db.query('SELECT design,plan FROM pm_reporting.checkpoints WHERE project_id=$1 AND report_id=$2 AND id=$3',[projectId,id,body.checkpointId])).rows[0]:null;
   return {r,checkpoint,...(body.action==='chat'?{project:await project(db,projectId)}:{})};
  },
  async op=>{
   const {r,checkpoint}=op.expected;
   const current=op.expected.current||await engine.call(projectId,'design',{id:r.engine_id},op.signal);
   if(!op.expected.current){if(body.token!==current.token)throw conflict();designs.validate(current.design);await operations.remember(pool,op,{...op.expected,current});}
   let plan=r.plan,provenance=r.provenance,recovery=r.recovery,nativeToken=current.token;
   const dispatch=async(action,payload)=>(await operations.dispatch(pool,op,action,payload,engine.call)).result;
   if(body.action==='checkpoint'){
    if(typeof body.name!=='string'||!body.name.trim()||body.name.length>160)throw Error('Name this design checkpoint');
    return {checkpoint:{design:current.design,plan,token:current.token},nativeToken};
   }
   if(body.action==='plan')plan=designs.validatePlan(body.plan,current.design);
   else if(body.action==='propose-plan')plan=designs.propose(current.design);
   else if(body.action==='clear'){
    recovery={design:current.design,plan};nativeToken=(await dispatch('clear',{id:r.engine_id,token:current.token})).token;plan={version:1,theme:'light',slides:[]};
   }else if(['restore','undo','chat','import'].includes(body.action)){
    let value,sourcePlan=plan;
    if(body.action==='restore'||body.action==='undo'){
     const saved=body.action==='undo'?recovery:checkpoint;if(!saved)throw Error('Design recovery unavailable');value=designs.validate(saved.design);sourcePlan=saved.plan;
    }else if(body.action==='chat'){
     let generated=op.expected.generated;
     if(!generated){
      if(!sourceDesign)throw Error('Validated model design required');
      generated=designs.validate(typeof sourceDesign==='function'?await sourceDesign(op):sourceDesign);
      await operations.remember(pool,op,{...op.expected,generated});
     }
     value=designs.validate(generated);
    }
    else{if(!sourceDesign)throw Error('Source access must be resolved before import');value=designs.portable(sourceDesign.design);sourcePlan=sourceDesign.plan;provenance={project:body.sourceProject,report:body.sourceReport,checkpoint:body.checkpointId||null,importedAt:op.created_at};}
    const applied=await dispatch('restore',{id:r.engine_id,design:value,token:current.token});nativeToken=applied.token;plan=designs.rebindPlan(sourcePlan,applied.mapping);recovery={design:current.design,plan:r.plan};
   }else throw Error('Unsupported reporting action');
   return {plan,recovery,provenance,nativeToken};
  },
  async(db,op,out)=>{
   const r=await report(db,projectId,id,true);if(String(r.revision)!==String(op.expected.r.revision))throw conflict();
   if(out.checkpoint){const c=out.checkpoint;await db.query('INSERT INTO pm_reporting.checkpoints(id,project_id,report_id,name,author,design,plan,design_token) VALUES($1,$2,$3,$4,$5,$6,$7,$8)',[uuid(),projectId,id,body.name.trim(),who,c.design,c.plan,c.token]);return {ok:true};}
   return (await db.query('UPDATE pm_reporting.reports SET plan=$3,recovery=$4,provenance=$5,revision=revision+1,updated_at=now() WHERE project_id=$1 AND id=$2 RETURNING revision',[projectId,id,out.plan,out.recovery,out.provenance])).rows[0];
  });
}
async function reconcile(pool,projectId,id,who,{sourceVerified=false,trackerId}={}){
 const op=await operations.intent(pool,projectId,id);
 if(op.state==='completed')return (await pool.query('SELECT result FROM pm_reporting.operations WHERE project_id=$1 AND id=$2',[projectId,id])).rows[0].result;
 if(['expired','superseded'].includes(op.state))throw operations.conflict('Operation expired; submit a new operation');
 if(op.kind==='create')return create(pool,projectId,op.request.title,op.id,{reconcile:true});
 if(op.kind==='sync')return sync(pool,projectId,{...op.request,trackerId,key:op.id,reconcile:true});
 if(op.kind==='mutate'){
  if(op.request.body.action==='import'&&!sourceVerified)throw Object.assign(Error('Revalidate source project membership before recovering this import'),{status:403});
  const generated=op.request.body.action==='chat'&&op.request.body.sourcePrompt?
   intent=>require('./chat.cjs').generate(intent.expected.project,op.request.body.sourcePrompt,intent.expected.current.design,intent.signal):op.request.sourceDesign;
  return mutate(pool,projectId,op.report_id,{...op.request.body,operationId:op.id},who,generated,{reconcile:true});
 }
 throw operations.conflict('Render output is discarded after lease expiry; prepare a fresh preview');
}
async function chat(pool,projectId,id,body,who){
 if(typeof body.prompt!=='string'||!body.prompt.trim()||body.prompt.length>8000)throw Error('Enter a reporting request (up to 8000 characters)');
 return mutate(pool,projectId,id,{action:'chat',revision:body.revision,token:body.token,operationId:body.operationId,sourcePrompt:body.prompt},who,
  intent=>require('./chat.cjs').generate(intent.expected.project,body.prompt,intent.expected.current.design,intent.signal));
}
module.exports={project,report,inspect,create,list,sync,mutate,reconcile,chat};
